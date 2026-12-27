import axios from "axios";
import crypto from "crypto";
import { Request, Response } from "express";
import { AuthenticatedRequest } from "../middleware/authMiddleware";
import prisma from "../lib/prisma";
import { getPlanConfig } from "../lib/subscription";

const initializePayment = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ status: "failed", message: "Unauthorized" });
  }

  try {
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
      const reference = event.data?.reference;
      if (typeof reference !== "string" || !reference) {
        return res.status(400).json({ status: "failed", message: "Missing payment reference" });
      }
      const customerEmail = event.data?.customer?.email;
      if (typeof customerEmail !== "string" || !customerEmail) {
        return res.status(400).json({ status: "failed", message: "Missing customer email" });
      }

      const user = await prisma.user.findUnique({
        where: { email: customerEmail },
      });

      if (!user) {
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
      } catch (err: any) {
        if (err?.code !== "P2002") throw err;
      }
    }

    res.status(200).json({ status: "success" });
  } catch (err: any) {
    return res.status(500).json({ status: "failed", message: err.message });
  }
};

export default { initializePayment, handleWebhook };
