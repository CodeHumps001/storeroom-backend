import axios from "axios";
import crypto from "crypto";
import { Request, Response } from "express";
import { AuthenticatedRequest } from "../middleware/authMiddleware";
import prisma from "../lib/prisma";
import { getPlanConfig } from "../lib/subscription";
import { DiscountError, priceCart } from "../lib/discounts";
import { emitOrganizationUpdate } from "../lib/realtime";

const initializePayment = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ status: "failed", message: "Unauthorized" });
  }

  try {
    if (!process.env.PAYSTACK_SECRET_KEY) {
      return res.status(503).json({ status: "failed", message: "Paystack is not configured" });
    }
    const config = await getPlanConfig();

    const user = await prisma.user.findUnique({
      where: { id: req.user.userId },
      select: { email: true },
    });

    if (!user) {
      return res
        .status(404)
        .json({ status: "failed", message: "User not found" });
    }

    const response = await axios.post(
      "https://api.paystack.co/transaction/initialize",
      {
        email: user.email,
        amount: Math.round(config.proMonthlyPrice * 100),
        callback_url: `${process.env.FRONTEND_URL}/settings?payment=success`,
        metadata: {
          purpose: "SUBSCRIPTION_PRO",
          organizationId: req.user.organizationId,
          userId: req.user.userId,
        },
      },
      {
        headers: {
          Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`,
        },
      },
    );

    res.status(200).json({
      status: "success",
      data: {
        authorizationUrl: response.data.data.authorization_url,
        reference: response.data.data.reference,
      },
    });
  } catch (err: any) {
    return res.status(500).json({ status: "failed", message: err.message });
  }
};

const initializePosPayment = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ status: "failed", message: "Unauthorized" });
  }
  if (!process.env.PAYSTACK_SECRET_KEY) {
    return res.status(503).json({ status: "failed", message: "Paystack is not configured" });
  }

  try {
    const paymentMethod = req.body?.paymentMethod;
    if (paymentMethod !== "CARD" && paymentMethod !== "MOBILE_MONEY") {
      return res.status(400).json({ status: "failed", message: "Choose Card or Mobile Money for Paystack checkout" });
    }

    const branchId = req.body?.branchId || req.header("x-branch-id") || req.user.branchId;
    const branch = await prisma.branch.findFirst({
      where: {
        id: typeof branchId === "string" ? branchId : "__none__",
        organizationId: req.user.organizationId,
        isActive: true,
        ...(req.user.allBranchesAccess ? {} : { id: req.user.branchId ?? "__none__" }),
      },
      select: { id: true },
    });
    if (!branch) {
      return res.status(403).json({ status: "failed", message: "Select an accessible active branch before checkout" });
    }

    const pricing = await priceCart(prisma, req.user, req.body?.items, {
      couponCode: req.body?.couponCode,
      manual: req.body?.manualDiscount,
    });
    for (const line of pricing.lines) {
      const stock = await prisma.branchStock.findUnique({
        where: { productId_branchId: { productId: line.productId, branchId: branch.id } },
        select: { quantity: true },
      });
      if (!stock || stock.quantity < line.quantity) {
        return res.status(409).json({ status: "failed", message: `Not enough stock for ${line.name} at the selected branch` });
      }
    }
    if (pricing.total <= 0) {
      return res.status(400).json({ status: "failed", message: "Sale total must be greater than zero" });
    }

    const user = await prisma.user.findUnique({
      where: { id: req.user.userId },
      select: { email: true },
    });
    if (!user) {
      return res.status(404).json({ status: "failed", message: "User not found" });
    }

    const response = await axios.post(
      "https://api.paystack.co/transaction/initialize",
      {
        email: user.email,
        amount: Math.round(pricing.total * 100),
        currency: "GHS",
        channels: paymentMethod === "CARD" ? ["card"] : ["mobile_money"],
        callback_url: `${process.env.FRONTEND_URL}/pos?payment=paystack`,
        metadata: {
          purpose: "POS_SALE",
          organizationId: req.user.organizationId,
          userId: req.user.userId,
          branchId: branch.id,
          paymentMethod,
          mobileMoneyProvider: paymentMethod === "MOBILE_MONEY"
            ? String(req.body?.mobileMoneyProvider ?? "")
            : "",
        },
      },
      {
        headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}` },
      },
    );

    return res.status(200).json({
      status: "success",
      data: {
        authorizationUrl: response.data.data.authorization_url,
        reference: response.data.data.reference,
      },
    });
  } catch (err: any) {
    if (err instanceof DiscountError) {
      return res.status(err.status).json({ status: "failed", message: err.message });
    }
    return res.status(502).json({
      status: "failed",
      message: err.response?.data?.message || "Could not start Paystack checkout",
    });
  }
};

const handleWebhook = async (req: Request, res: Response) => {
  try {
    ("Webhook hit");

    // Get raw body for signature verification
    const rawBody =
      req.body instanceof Buffer
        ? req.body.toString("utf8")
        : JSON.stringify(req.body);

    const hash = crypto
      .createHmac("sha512", process.env.PAYSTACK_SECRET_KEY as string)
      .update(rawBody)
      .digest("hex");

    const paystackSignature = req.headers["x-paystack-signature"];

    if (
      typeof paystackSignature !== "string" ||
      Buffer.byteLength(paystackSignature) !== Buffer.byteLength(hash) ||
      !crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(paystackSignature))
    ) {
      return res
        .status(401)
        .json({ status: "failed", message: "Invalid signature" });
    }

    const event =
      req.body instanceof Buffer
        ? JSON.parse(req.body.toString("utf8"))
        : req.body;

    if (event.event === "charge.success") {
      if (event.data?.metadata?.purpose !== "SUBSCRIPTION_PRO") {
        return res.status(200).json({ status: "success" });
      }
      const reference = event.data?.reference;
      if (typeof reference !== "string" || !reference) {
        return res.status(400).json({ status: "failed", message: "Missing payment reference" });
      }
      const customerEmail = event.data?.customer?.email;
      if (typeof customerEmail !== "string" || !customerEmail) {
        return res.status(400).json({ status: "failed", message: "Missing customer email" });
      }

      const user = await prisma.user.findUnique({
        where: { id: event.data.metadata.userId },
      });

      if (!user || user.email !== customerEmail || user.organizationId !== event.data.metadata.organizationId) {
        return res.status(200).json({ status: "success" });
      }

      const config = await getPlanConfig();
      if (
        !Number.isFinite(Number(event.data.amount)) ||
        Number(event.data.amount) < Math.round(config.proMonthlyPrice * 100)
      ) {
        return res.status(400).json({ status: "failed", message: "Payment amount does not match the current PRO price" });
      }

      try {
        await prisma.$transaction(async (tx) => {
          await tx.paymentWebhookEvent.create({ data: { id: `paystack:${reference}` } });
          const organization = await tx.organization.findUnique({
            where: { id: user.organizationId },
            select: { subscriptionExpiry: true, currentPeriodEnd: true },
          });
          if (!organization) throw new Error("Organization not found");
          const now = new Date();
          const currentPeriodEnd =
            organization.currentPeriodEnd ?? organization.subscriptionExpiry;
          const periodStart =
            currentPeriodEnd && currentPeriodEnd > now
              ? currentPeriodEnd
              : now;
          const periodEnd = new Date(periodStart);
          periodEnd.setMonth(periodEnd.getMonth() + 1);
          await tx.organization.update({
            where: { id: user.organizationId },
            data: {
              plan: "PRO",
              subscriptionStatus: "ACTIVE",
              subscriptionExpiry: periodEnd,
              currentPeriodEnd: periodEnd,
              isSuspended: false,
            },
          });
        });
        emitOrganizationUpdate(user.organizationId, {
          branchId: null,
          entities: ["subscription", "organization"],
        });
      } catch (err: any) {
        if (err?.code !== "P2002") throw err;
      }
    }

    res.status(200).json({ status: "success" });
  } catch (err: any) {
    return res.status(500).json({ status: "failed", message: err.message });
  }
};

export default { initializePayment, initializePosPayment, handleWebhook };
