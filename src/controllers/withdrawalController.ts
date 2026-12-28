import { Response } from "express";
import { PayoutMethod, Prisma, PrismaClient, WithdrawalStatus } from "@prisma/client";
import prisma from "../lib/prisma";
import { AuthenticatedRequest } from "../middleware/authMiddleware";
import { normalizeGhanaPhone } from "../lib/phone";
import { emitOrganizationUpdate } from "../lib/realtime";
import { dispatchPushNotifications } from "../lib/webPush";

type DatabaseClient = PrismaClient | Prisma.TransactionClient;

const RESERVED_STATUSES: WithdrawalStatus[] = [
  "PENDING",
  "APPROVED",
  "PROCESSING",
  "PAID",
];

async function getFinanceSummary(db: DatabaseClient, organizationId: string) {
  const [paystackSales, withdrawals] = await Promise.all([
    db.sale.aggregate({
      where: {
        organizationId,
        paymentMethod: { in: ["CARD", "MOBILE_MONEY"] },
        paymentStatus: "PAID",
        paymentReference: { not: null },
      },
      _sum: { totalAmount: true },
    }),
    db.withdrawalRequest.aggregate({
      where: { organizationId, status: { in: RESERVED_STATUSES } },
      _sum: { amountPesewas: true },
    }),
  ]);
  const grossPaystackSalesPesewas = Math.round((paystackSales._sum.totalAmount ?? 0) * 100);
  const reservedWithdrawalPesewas = withdrawals._sum.amountPesewas ?? 0;
  return {
    grossPaystackSalesPesewas,
    reservedWithdrawalPesewas,
    availableWithdrawalPesewas: Math.max(0, grossPaystackSalesPesewas - reservedWithdrawalPesewas),
  };
}

const getWithdrawals = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ status: "failed", message: "Unauthorized" });
  try {
    const [summary, requests] = await Promise.all([
      getFinanceSummary(prisma, req.user.organizationId),
      prisma.withdrawalRequest.findMany({
        where: { organizationId: req.user.organizationId },
        orderBy: { requestedAt: "desc" },
      }),
    ]);
    return res.status(200).json({
      status: "success",
      data: {
        summary,
        requests: requests.map((request) => ({
          ...request,
          accountNumber: `****${request.accountNumber.slice(-4)}`,
        })),
      },
    });
  } catch (error) {
    console.error("Could not load withdrawal data:", error);
    return res.status(500).json({ status: "failed", message: "Could not load withdrawal data" });
  }
};

const createWithdrawal = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ status: "failed", message: "Unauthorized" });

  const amount = Number(req.body.amount);
  if (!Number.isFinite(amount) || amount <= 0 || !Number.isInteger(amount * 100)) {
    return res.status(400).json({ status: "failed", message: "Enter a withdrawal amount with up to two decimal places" });
  }
  const amountPesewas = Math.round(amount * 100);
  const payoutMethod = req.body.payoutMethod as PayoutMethod;
  if (payoutMethod !== "BANK" && payoutMethod !== "MOBILE_MONEY") {
    return res.status(400).json({ status: "failed", message: "Choose Bank or Mobile Money as the payout method" });
  }
  const recipientName = typeof req.body.recipientName === "string" ? req.body.recipientName.trim() : "";
  if (!recipientName || recipientName.length > 120) {
    return res.status(400).json({ status: "failed", message: "Enter the account holder's name" });
  }

  let accountNumber: string;
  let bankName: string | null = null;
  let mobileNetwork: string | null = null;
  if (payoutMethod === "BANK") {
    accountNumber = typeof req.body.accountNumber === "string" ? req.body.accountNumber.trim() : "";
    bankName = typeof req.body.bankName === "string" ? req.body.bankName.trim() : "";
    if (!/^[\da-zA-Z-]{5,34}$/.test(accountNumber) || !bankName || bankName.length > 100) {
      return res.status(400).json({ status: "failed", message: "Enter a valid bank name and account number" });
    }
  } else {
    const normalizedPhone = normalizeGhanaPhone(req.body.accountNumber);
    const network = typeof req.body.mobileNetwork === "string"
      ? req.body.mobileNetwork.trim().toUpperCase()
      : "";
    if (!normalizedPhone || !["MTN", "TELECEL", "AT"].includes(network)) {
      return res.status(400).json({ status: "failed", message: "Enter a valid Ghanaian mobile money number and network" });
    }
    mobileNetwork = network;
    accountNumber = normalizedPhone;
  }

  try {
    const created = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Organization" WHERE "id" = ${req.user!.organizationId} FOR UPDATE`;
      const summary = await getFinanceSummary(tx, req.user!.organizationId);
      if (amountPesewas > summary.availableWithdrawalPesewas) {
        throw new Error("INSUFFICIENT_AVAILABLE_BALANCE");
      }
      const user = await tx.user.findUnique({
        where: { id: req.user!.userId },
        select: { name: true },
      });
      if (!user) throw new Error("REQUESTING_USER_NOT_FOUND");
      const [organization, admins] = await Promise.all([
        tx.organization.findUnique({
          where: { id: req.user!.organizationId },
          select: { organizationName: true },
        }),
        tx.user.findMany({
          where: { role: "SUPER_ADMIN" },
          select: { id: true, organizationId: true },
        }),
      ]);
      if (!organization) throw new Error("REQUESTING_ORGANIZATION_NOT_FOUND");
      if (!admins.length) throw new Error("NO_SUPER_ADMINS_AVAILABLE");

      const withdrawal = await tx.withdrawalRequest.create({
        data: {
          organizationId: req.user!.organizationId,
          requestedById: req.user!.userId,
          requestedByName: user.name,
          amountPesewas,
          payoutMethod,
          recipientName,
          accountNumber,
          bankName,
          mobileNetwork,
        },
      });
      const notifications = await Promise.all(admins.map((admin) => tx.notification.create({
        data: {
          organizationId: admin.organizationId,
          userId: admin.id,
          type: "WITHDRAWAL",
          title: "New payout request",
          message: `${organization.organizationName} requested a payout of GHS ${(amountPesewas / 100).toFixed(2)}.`,
          link: "/super-admin",
        },
        select: { id: true },
      })));
      return { withdrawal, notificationIds: notifications.map(({ id }) => id) };
    });
    emitOrganizationUpdate(req.user.organizationId, { branchId: null, entities: ["withdrawals", "notifications"] });
    void dispatchPushNotifications(created.notificationIds).catch((error) => {
      console.error("Dispatching payout request notifications failed:", error);
    });
    return res.status(201).json({ status: "success", data: created.withdrawal, message: "Withdrawal request submitted for admin review." });
  } catch (error) {
    if (error instanceof Error && error.message === "INSUFFICIENT_AVAILABLE_BALANCE") {
      return res.status(409).json({ status: "failed", message: "The request exceeds your available Paystack sales balance" });
    }
    if (error instanceof Error && error.message === "REQUESTING_USER_NOT_FOUND") {
      return res.status(401).json({ status: "failed", message: "Requesting user was not found" });
    }
    if (error instanceof Error && error.message === "NO_SUPER_ADMINS_AVAILABLE") {
      return res.status(503).json({ status: "failed", message: "Payout requests are temporarily unavailable because no platform administrator can be notified" });
    }
    console.error("Could not create withdrawal request:", error);
    return res.status(500).json({ status: "failed", message: "Could not submit withdrawal request" });
  }
};

export default { getWithdrawals, createWithdrawal };
