import { Response } from "express";
import axios from "axios";
import prisma from "../lib/prisma";

import PDFDocument from "pdfkit";
import { AuthenticatedRequest } from "../middleware/authMiddleware";
import smsService from "../lib/sms";
import { getOrganizationEntitlements } from "../lib/subscription";
import { getBranchScope } from "../lib/branchScope";
import { DiscountError, priceCart, redeemCoupon, redeemVoucher } from "../lib/discounts";
import { emitOrganizationUpdate } from "../lib/realtime";
import { dispatchPushNotifications } from "../lib/webPush";

const createSale = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ status: "failed", message: "Unauthorized" });
  }

  try {
    const organizationId = req.user.organizationId;
    const entitlements = await getOrganizationEntitlements(organizationId);
    if (entitlements.suspended) {
      return res.status(403).json({ status: "failed", message: "This store is suspended. Contact Storeroom support." });
    }
    const userId = req.user.userId;
    const {
      items,
      amountPaid,
      paymentMethod: rawPaymentMethod,
      paymentReference,
      payments,
      customerPhone,
      customerName,
      couponCode,
      manualDiscount,
      paystackReference: rawPaystackReference,
    } = req.body;
    const rawBranchId = req.body.branchId || req.header("x-branch-id") || req.user.branchId;
    const requestedBranchId = rawBranchId === "all" ? null : rawBranchId;
    const branch = requestedBranchId
      ? await prisma.branch.findFirst({
          where: {
            id: String(requestedBranchId),
            organizationId,
            isActive: true,
            ...(req.user.allBranchesAccess ? {} : { id: req.user.branchId ?? "__none__" }),
          },
        })
      : await prisma.branch.findFirst({
          where: {
            organizationId,
            isMainBranch: true,
            ...(req.user.allBranchesAccess ? {} : { id: req.user.branchId ?? "__none__" }),
          },
        });
    if (!branch) {
      return res.status(403).json({ status: "failed", message: "Select an accessible active branch before checkout" });
    }

    const paymentMethod =
      rawPaymentMethod === "MOMO" ? "MOBILE_MONEY" : rawPaymentMethod;
    const acceptedMethods = ["CASH", "MOBILE_MONEY", "CARD", "CREDIT", "SPLIT"];
    if (!acceptedMethods.includes(paymentMethod)) {
      return res.status(400).json({ status: "failed", message: "Select a valid payment method" });
    }

    const pricing = await priceCart(prisma, req.user, items, {
      couponCode,
      manual: manualDiscount,
    });
    const totalAmount = pricing.total;
    const subtotal = pricing.subtotal;
    const productSnapshots: {
      productId: string;
      productName: string;
      quantity: number;
      priceAtSale: number;
      discountAmount: number;
    }[] = [];

    // Validate stock for every item at the selected branch.
    for (const line of pricing.lines) {
      const stock = await prisma.branchStock.findUnique({
        where: { productId_branchId: { productId: line.productId, branchId: branch.id } },
      });
      if (!stock || stock.quantity < line.quantity) {
        return res.status(400).json({
          status: "failed",
          message: `Not enough stock for ${line.name} at ${branch.name}. Available: ${stock?.quantity ?? 0}`,
        });
      }
      productSnapshots.push({
        productId: line.productId,
        productName: line.name,
        quantity: line.quantity,
        priceAtSale: line.unitPrice,
        discountAmount: line.discountAmount,
      });
    }

    const paymentLines = Array.isArray(payments)
      ? payments.filter((payment: any) => payment && Number.isFinite(Number(payment.amount)) && Number(payment.amount) > 0)
      : [];
    const normalizedPaymentMethod = paymentMethod === "SPLIT"
      ? "SPLIT"
      : paymentMethod;
    let totalPaid = normalizedPaymentMethod === "CREDIT"
      ? 0
      : normalizedPaymentMethod === "SPLIT"
        ? paymentLines.reduce((sum: number, payment: any) => sum + Number(payment.amount), 0)
        : Number(amountPaid ?? 0);
    if (!Number.isFinite(totalPaid) || totalPaid < 0) {
      return res.status(400).json({ status: "failed", message: "Enter a valid payment amount" });
    }
    if (normalizedPaymentMethod === "SPLIT" && !paymentLines.length) {
      return res.status(400).json({ status: "failed", message: "Add at least one valid split payment" });
    }
    if (
      normalizedPaymentMethod === "SPLIT" &&
      paymentLines.some((payment: any) => !["CASH", "MOMO", "MOBILE_MONEY", "CARD"].includes(payment.method))
    ) {
      return res.status(400).json({ status: "failed", message: "Split payments must use cash, mobile money or card" });
    }
    if (
      normalizedPaymentMethod === "SPLIT" &&
      paymentLines.some((payment: any) => payment.method !== "CASH")
    ) {
      return res.status(400).json({
        status: "failed",
        message: "Split Card or Mobile Money payments are not supported. Select that payment method directly to use Paystack.",
      });
    }
    if (normalizedPaymentMethod === "SPLIT" && totalPaid > totalAmount) {
      return res.status(400).json({ status: "failed", message: "Split payments cannot exceed the sale total" });
    }
    let paystackReference: string | null = null;
    if (normalizedPaymentMethod === "CARD" || normalizedPaymentMethod === "MOBILE_MONEY") {
      paystackReference = typeof rawPaystackReference === "string" ? rawPaystackReference.trim() : "";
      if (!paystackReference) {
        return res.status(400).json({ status: "failed", message: "Paystack confirmation is required for Card and Mobile Money sales" });
      }
      if (!process.env.PAYSTACK_SECRET_KEY) {
        return res.status(503).json({ status: "failed", message: "Paystack is not configured" });
      }
      const verified = await axios.get(
        `https://api.paystack.co/transaction/verify/${encodeURIComponent(paystackReference)}`,
        { headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` } },
      );
      const transaction = verified.data?.data;
      const metadata = transaction?.metadata;
      if (
        transaction?.status !== "success" ||
        transaction?.currency !== "GHS" ||
        Number(transaction?.amount) !== Math.round(totalAmount * 100) ||
        metadata?.purpose !== "POS_SALE" ||
        metadata?.organizationId !== organizationId ||
        metadata?.userId !== userId ||
        metadata?.branchId !== branch.id ||
        metadata?.paymentMethod !== normalizedPaymentMethod
      ) {
        return res.status(402).json({ status: "failed", message: "Paystack could not confirm the full sale payment" });
      }
      if (await prisma.paymentWebhookEvent.findUnique({ where: { id: `pos:${paystackReference}` } })) {
        return res.status(409).json({ status: "failed", message: "This Paystack payment has already been used" });
      }
      totalPaid = totalAmount;
    } else if (rawPaystackReference) {
      return res.status(400).json({ status: "failed", message: "Paystack reference is only valid for Card or Mobile Money sales" });
    }
    if (totalPaid < totalAmount && (!customerName || !String(customerName).trim())) {
      return res.status(400).json({
        status: "failed",
        message: "Customer name is required for credit or partial payment",
      });
    }
    if (totalPaid < totalAmount && !entitlements.pro) {
      return res.status(403).json({ status: "failed", message: "Credit and partial sales require the PRO plan" });
    }
    if (normalizedPaymentMethod === "CASH" && totalPaid < totalAmount) {
      return res.status(400).json({ status: "failed", message: "Cash received must cover the sale total" });
    }
    const paymentStatus = totalPaid >= totalAmount
      ? "PAID"
      : totalPaid > 0
        ? "PARTIAL"
        : "CREDIT_PENDING";

    // Step 2: Create Sale + SaleItems + decrement stock in one transaction
    const notificationIds: string[] = [];
    const sale = await prisma.$transaction(async (tx) => {
      if (paystackReference) {
        await tx.paymentWebhookEvent.create({ data: { id: `pos:${paystackReference}` } });
      }
      const change = Math.max(0, totalPaid - totalAmount);
      const newSale = await tx.sale.create({
        data: {
          totalAmount,
          subtotal,
          discountAmount: pricing.discountAmount,
          discountSource: pricing.discountSource,
          discountNote: pricing.discountNote,
          couponCode: pricing.couponCode,
          couponId: pricing.couponId,
          voucherId: pricing.voucherId,
          amountPaid: totalPaid,
          change,
          changeGiven: change,
          paymentMethod,
          paymentStatus,
          paymentReference: paystackReference || (paymentReference ? String(paymentReference).trim() : null),
          organizationId,
          branchId: branch.id,
          userId,
          ...(normalizedPaymentMethod === "SPLIT"
            ? {
                payments: {
                  create: paymentLines.map((payment: any) => ({
                    method: payment.method === "MOMO" ? "MOBILE_MONEY" : payment.method,
                    amount: Number(payment.amount),
                    reference: payment.reference ? String(payment.reference).trim() : null,
                  })),
                },
              }
            : {
                payments: {
                  create: [{ method: normalizedPaymentMethod, amount: totalPaid, reference: paymentReference || null }],
                },
              }),
          items: {
            create: productSnapshots.map((snapshot) => ({
              productId: snapshot.productId,
              quantity: snapshot.quantity,
              priceAtSale: snapshot.priceAtSale,
              discountAmount: snapshot.discountAmount,
            })),
          },
        },
        include: {
          branch: { select: { name: true } },
          items: {
            include: {
              product: true,
            },
          },
        },
      });

      if (pricing.couponId) await redeemCoupon(tx, pricing.couponId);
      if (pricing.voucherId) await redeemVoucher(tx, pricing.voucherId, newSale.id);

      const saleCreatedNotification = await tx.notification.create({
        data: {
          organizationId,
          branchId: branch.id,
          type: "SALE",
          title: "Sale completed",
          message: `A sale of GHS ${totalAmount.toFixed(2)} was completed at ${branch.name}.`,
          link: "/reports",
        },
      });
      notificationIds.push(saleCreatedNotification.id);

      for (const snapshot of productSnapshots) {
        const updated = await tx.branchStock.updateMany({
          where: {
            productId: snapshot.productId,
            branchId: branch.id,
            quantity: { gte: snapshot.quantity },
          },
          data: { quantity: { decrement: snapshot.quantity } },
        });
        if (updated.count !== 1) throw new Error(`Not enough stock for ${snapshot.productName} at ${branch.name}`);
        const currentStock = await tx.branchStock.findUnique({
          where: { productId_branchId: { productId: snapshot.productId, branchId: branch.id } },
          select: { quantity: true, lowStockThreshold: true },
        });
        if (currentStock && currentStock.quantity <= currentStock.lowStockThreshold) {
          const stockNotification = await tx.notification.create({
            data: {
              organizationId,
              branchId: branch.id,
              type: currentStock.quantity === 0 ? "OUT_OF_STOCK" : "LOW_STOCK",
              title: currentStock.quantity === 0 ? "Product out of stock" : "Low stock alert",
              message: `${snapshot.productName} has ${currentStock.quantity} unit(s) remaining at ${branch.name}.`,
              link: "/products",
            },
          });
          notificationIds.push(stockNotification.id);
        }
      }
      if (totalPaid < totalAmount) {
        await tx.credit.create({
          data: {
            customerName: String(customerName).trim(),
            customerPhone: customerPhone ? String(customerPhone).trim() : null,
            amount: totalAmount,
            amountPaid: totalPaid,
            isPaid: false,
            organizationId,
            branchId: branch.id,
            saleId: newSale.id,
            note: `POS sale ${newSale.id}`,
          },
        });
        const creditNotification = await tx.notification.create({
          data: {
            organizationId,
            branchId: branch.id,
            type: "CREDIT_DUE",
            title: "Credit balance added",
            message: `${String(customerName).trim()} has an outstanding balance of GHS ${(totalAmount - totalPaid).toFixed(2)}.`,
            link: "/credits",
          },
        });
        notificationIds.push(creditNotification.id);
      }
      const saleRecordedNotification = await tx.notification.create({
        data: {
          organizationId,
          branchId: branch.id,
          type: "SALE",
          title: "Sale recorded",
          message: `GHS ${totalAmount.toFixed(2)} sale recorded by ${req.user!.role} at ${branch.name}.`,
          link: "/sales",
        },
      });
      notificationIds.push(saleRecordedNotification.id);

      return newSale;
    });

    emitOrganizationUpdate(organizationId, {
      branchId: branch.id,
      entities: ["sales", "inventory", "credits", "dashboard", "reports", "notifications"],
    });
    void dispatchPushNotifications(notificationIds).catch((error) => {
      console.error("Dispatching sale notifications failed:", error);
    });

    // Send SMS receipt if customer phone was provided
    if (customerPhone) {
      try {
        const [organization, cashier] = await Promise.all([
          prisma.organization.findUnique({
            where: { id: organizationId },
            select: { organizationName: true, location: true, contact: true },
          }),
          prisma.user.findUnique({
            where: { id: userId },
            select: { name: true },
          }),
        ]);

        const storeName = (
          organization?.organizationName || "Our Store"
        ).toUpperCase();
        const change = Math.max(0, totalPaid - totalAmount);
        const cashierName = cashier?.name || "Staff";

        const itemLines = productSnapshots.map((s) => {
          const lineTotal = (s.priceAtSale * s.quantity).toFixed(2);
          return `${s.quantity}x ${s.productName} - GHS ${lineTotal}`;
        });

        const messageLines = [
          storeName,
          "SALE RECEIPT",
          "------------------------------",
          `Receipt #: ${sale.id.slice(-8).toUpperCase()}`,
          `Date: ${new Date().toLocaleDateString()} ${new Date().toLocaleTimeString()}`,
          `Cashier: ${cashierName}`,
          `Branch: ${branch.name}`,
          `Payment: ${paymentMethod}`,
          "------------------------------",
          ...itemLines,
          "------------------------------",
          `Total: GHS ${totalAmount.toFixed(2)}`,
          `Paid: GHS ${totalPaid.toFixed(2)} (${paymentMethod})`,
          `Change: GHS ${change.toFixed(2)}`,
          "------------------------------",
          `Thank you for shopping with ${organization?.organizationName || "us"}!`,
        ];

        if (organization?.location || organization?.contact) {
          messageLines.push(
            [organization?.location, organization?.contact]
              .filter(Boolean)
              .join(" | "),
          );
        }

        const message = messageLines.join("\n");

        await smsService.sendSMS(customerPhone, message);
        console.log(`SMS receipt sent to ${customerPhone}`);
      } catch (smsError) {
        console.error("Failed to send SMS receipt:", smsError);
        // Don't fail the sale if SMS fails
      }
    }

    res.status(201).json({
      status: "success",
      message: customerPhone
        ? "Sale recorded successfully and SMS receipt sent"
        : "Sale recorded successfully",
      data: sale,
    });
  } catch (err: any) {
    if (err instanceof DiscountError) {
      return res.status(err.status).json({ status: "failed", message: err.message });
    }
    if (err?.code === "P2002" && typeof req.body?.paystackReference === "string") {
      return res.status(409).json({ status: "failed", message: "This Paystack payment has already been used" });
    }
    if (axios.isAxiosError(err)) {
      return res.status(502).json({ status: "failed", message: "Could not verify the Paystack payment" });
    }
    if (err?.message?.startsWith("Not enough stock for")) {
      return res.status(409).json({ status: "failed", message: err.message });
    }
    return res.status(500).json({ status: "failed", message: err.message });
  }
};

const getSales = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ status: "failed", message: "Unauthorized" });
  }
  try {
    const branchScope = getBranchScope(req);
    if (!branchScope) return res.status(403).json({ status: "failed", message: "Branch access denied" });
    const sales = await prisma.sale.findMany({
      where: {
        organizationId: req.user.organizationId,
        ...(branchScope.branchId ? { branchId: branchScope.branchId } : {}),
      },
      include: { items: true, branch: { select: { name: true } }, payments: true },
    });

    res.status(200).json({ status: "success", data: sales });
  } catch (err: any) {
    return res.status(500).json({ status: "failed", message: err.message });
  }
};

const getSale = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ status: "failed", message: "Unauthorized" });
  }
  try {
    const { id } = req.params as { id: string };
    const branchScope = getBranchScope(req);
    if (!branchScope) return res.status(403).json({ status: "failed", message: "Branch access denied" });
    const sale = await prisma.sale.findUnique({
      where: { id, organizationId: req.user.organizationId },
      include: {
        items: true,
        branch: { select: { name: true } },
        payments: true,
      },
    });
    if (!sale) {
      return res
        .status(404)
        .json({ status: "failed", message: "Sale not found" });
    }
    if (branchScope.branchId && sale.branchId !== branchScope.branchId) {
      return res.status(404).json({ status: "failed", message: "Sale not found" });
    }

    res.status(200).json({ status: "success", data: sale });
  } catch (err: any) {
    return res.status(500).json({ status: "failed", message: err.message });
  }
};

//PDF RECEIPT

const generateReceipt = async (req: AuthenticatedRequest, res: Response) => {
  try {
    if (!req.user) {
      return res
        .status(401)
        .json({ status: "failed", message: "Unauthorized" });
    }

    const { id } = req.params as { id: string };

    const sale = await prisma.sale.findFirst({
      where: { id, organizationId: req.user.organizationId },
      include: {
        items: {
          include: {
            product: { select: { name: true } },
          },
        },
        organization: {
          select: { organizationName: true, location: true, contact: true },
        },
        branch: { select: { name: true } },
        payments: true,
        user: {
          select: { name: true },
        },
      },
    });

    if (!sale) {
      return res
        .status(404)
        .json({ status: "failed", message: "Sale not found" });
    }

    const doc = new PDFDocument({ margin: 50 });

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename=receipt-${id}.pdf`);
    doc.pipe(res);

    const strokeColor = "#E4E4E7";
    const primaryTextColor = "#18181B";
    const secondaryTextColor = "#71717A";
    const accentColor = "#16A34A"; // Green accent for totals
    const pageBottom = doc.page.height - 50; // bottom margin boundary

    // ── HEADER ──────────────────────────────────────────────
    doc
      .fillColor(primaryTextColor)
      .fontSize(22)
      .font("Helvetica-Bold")
      .text(sale.organization.organizationName, 50, 50);

    doc
      .fillColor(secondaryTextColor)
      .fontSize(9)
      .font("Helvetica")
      .text(sale.organization.location)
      .text(sale.organization.contact);

    doc
      .fillColor(primaryTextColor)
      .fontSize(16)
      .font("Helvetica-Bold")
      .text("RECEIPT", 400, 50, { align: "right", width: 160 });

    doc
      .fillColor(secondaryTextColor)
      .fontSize(9)
      .font("Helvetica")
      .text(`ID: #${id.slice(-8).toUpperCase()}`, 400, 72, {
        align: "right",
        width: 160,
      })
      .text(`Date: ${new Date(sale.createdAt).toLocaleDateString()}`, 400, 85, {
        align: "right",
        width: 160,
      })
      .text(`Cashier: ${sale.user?.name || "Staff"}`, 400, 98, {
        align: "right",
        width: 160,
      })
      .text(`Branch: ${sale.branch.name}`, 400, 111, {
        align: "right",
        width: 160,
      });

    // ── DIVIDER ─────────────────────────────────────────────
    doc.moveDown(2);
    doc
      .moveTo(50, doc.y)
      .lineTo(560, doc.y)
      .strokeColor(strokeColor)
      .lineWidth(1)
      .stroke();
    doc.moveDown(1.5);

    // ── TABLE HEADERS ────────────────────────────────────────
    const currentY = doc.y;
    doc.fillColor(secondaryTextColor).fontSize(9).font("Helvetica-Bold");
    doc.text("ITEM DESCRIPTION", 50, currentY, { width: 240 });
    doc.text("QTY", 300, currentY, { width: 50, align: "center" });
    doc.text("PRICE", 360, currentY, { width: 90, align: "right" });
    doc.text("SUBTOTAL", 460, currentY, { width: 100, align: "right" });

    doc.moveDown(0.8);
    doc
      .moveTo(50, doc.y)
      .lineTo(560, doc.y)
      .strokeColor(strokeColor)
      .lineWidth(1)
      .stroke();
    doc.moveDown(0.8);

    // ── ITEMS ────────────────────────────────────────────────
    doc.fillColor(primaryTextColor);
    for (const item of sale.items) {
      const subtotal = item.quantity * item.priceAtSale;

      // Measure how tall the (possibly wrapping) item name will be
      // so rows with long product names don't overlap the next row.
      const nameHeight = doc
        .font("Helvetica-Bold")
        .fontSize(10)
        .heightOfString(item.product.name, { width: 240 });
      const rowHeight = Math.max(nameHeight, 14) + 8; // padding between rows

      // Page-break guard: start a new page if this row won't fit
      if (doc.y + rowHeight > pageBottom) {
        doc.addPage();
      }

      const itemY = doc.y;

      doc
        .font("Helvetica-Bold")
        .fontSize(10)
        .text(item.product.name, 50, itemY, { width: 240 });
      doc.font("Helvetica").fontSize(10);
      doc.text(String(item.quantity), 300, itemY, {
        width: 50,
        align: "center",
      });
      doc.text(`GHS ${item.priceAtSale.toFixed(2)}`, 360, itemY, {
        width: 90,
        align: "right",
      });
      doc
        .font("Helvetica-Bold")
        .text(`GHS ${subtotal.toFixed(2)}`, 460, itemY, {
          width: 100,
          align: "right",
        });

      // Advance by the actual measured row height, not a fixed guess
      doc.y = itemY + rowHeight;
    }

    // Guard the totals section too — start a fresh page if it won't fit
    if (doc.y + 150 > pageBottom) {
      doc.addPage();
    }

    // ── TOTALS SECTION ───────────────────────────────────────
    doc
      .moveTo(350, doc.y)
      .lineTo(560, doc.y)
      .strokeColor(strokeColor)
      .lineWidth(1)
      .stroke();
    doc.moveDown(1);

    // Total Due
    const totalY = doc.y;
    doc.fillColor(secondaryTextColor).font("Helvetica-Bold").fontSize(10);
    doc.text("TOTAL DUE", 350, totalY, { width: 100, align: "left" });
    doc.fillColor(accentColor).fontSize(16).font("Helvetica-Bold");
    doc.text(`GHS ${sale.totalAmount.toFixed(2)}`, 450, totalY - 5, {
      width: 110,
      align: "right",
    });

    doc.moveDown(1.5);

    // Payment Method
    if (sale.paymentMethod) {
      const pmY = doc.y;
      doc.fillColor(secondaryTextColor).font("Helvetica").fontSize(9);
      doc.text("Payment Method", 350, pmY, { width: 110, align: "left" });
      doc.fillColor(primaryTextColor).font("Helvetica-Bold").fontSize(9);
      doc.text(sale.paymentMethod, 460, pmY, { width: 100, align: "right" });
      doc.moveDown(0.8);
    }
    if (sale.payments.length) {
      for (const payment of sale.payments) {
        const paymentY = doc.y;
        const label = payment.method === "MOBILE_MONEY" || payment.method === "MOMO"
          ? "Mobile Money"
          : payment.method;
        doc.fillColor(secondaryTextColor).font("Helvetica").fontSize(9);
        doc.text(label, 350, paymentY, { width: 110, align: "left" });
        doc.fillColor(primaryTextColor).font("Helvetica-Bold").fontSize(9);
        doc.text(`GHS ${payment.amount.toFixed(2)}`, 460, paymentY, { width: 100, align: "right" });
        doc.moveDown(0.8);
      }
    }

    // Amount Paid
    if (sale.amountPaid) {
      const apY = doc.y;
      doc.fillColor(secondaryTextColor).font("Helvetica").fontSize(9);
      doc.text("Amount Paid", 350, apY, { width: 110, align: "left" });
      doc.fillColor(primaryTextColor).font("Helvetica-Bold").fontSize(9);
      doc.text(`GHS ${sale.amountPaid.toFixed(2)}`, 460, apY, {
        width: 100,
        align: "right",
      });
      doc.moveDown(0.8);

      // Change
      const change = sale.changeGiven ?? sale.change ?? 0;
      const chY = doc.y;
      doc.fillColor(secondaryTextColor).font("Helvetica").fontSize(9);
      doc.text("Change", 350, chY, { width: 110, align: "left" });
      doc.fillColor(accentColor).font("Helvetica-Bold").fontSize(9);
      doc.text(`GHS ${change.toFixed(2)}`, 460, chY, {
        width: 100,
        align: "right",
      });
    }

    // ── FOOTER ───────────────────────────────────────────────
    doc.moveDown(4);
    doc
      .moveTo(50, doc.y)
      .lineTo(560, doc.y)
      .strokeColor(strokeColor)
      .lineWidth(0.5)
      .stroke();
    doc.moveDown(1.5);
    doc
      .fillColor(secondaryTextColor)
      .fontSize(9)
      .font("Helvetica")
      .text("Thank you for your patronage!", { align: "center" });
    doc.moveDown(0.5);
    doc.text("Powered by Storeroom", { align: "center" });

    doc.end();
  } catch (err: any) {
    return res.status(500).json({ status: "failed", message: err.message });
  }
};

const testSMS = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { phoneNumber, message } = req.body;

    const result = await smsService.sendSMS(phoneNumber, message);

    res.status(200).json({
      status: "success",
      message: "SMS sent successfully",
      data: result,
    });
  } catch (err: any) {
    res.status(500).json({
      status: "failed",
      message: err.message,
    });
  }
};

export default { createSale, getSale, getSales, generateReceipt, testSMS };
