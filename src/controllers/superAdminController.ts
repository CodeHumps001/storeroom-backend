import { Response } from "express";
import prisma from "../lib/prisma";
import { AuthenticatedRequest } from "../middleware/authMiddleware";
import { getPlanConfig } from "../lib/subscription";
import { WithdrawalStatus } from "@prisma/client";
import { emitOrganizationUpdate, emitPlatformUpdate } from "../lib/realtime";
import { dispatchPushNotifications } from "../lib/webPush";

const getOverview = async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const now = new Date();
    const [totalStores, totalBranches, activeSubscriptions, trialStores, expiredSubscriptions, sales, paystackSales, recentSignups, config] =
      await Promise.all([
        prisma.organization.count({ where: { id: { not: "platform" } } }),
        prisma.branch.count({ where: { organization: { id: { not: "platform" } } } }),
        prisma.organization.count({
          where: {
            id: { not: "platform" },
            plan: "PRO",
            subscriptionStatus: "ACTIVE",
            OR: [
              { currentPeriodEnd: { gt: now } },
              { currentPeriodEnd: null, subscriptionExpiry: { gt: now } },
            ],
          },
        }),
        prisma.organization.count({ where: { id: { not: "platform" }, trialEnd: { gt: now } } }),
        prisma.organization.count({
          where: {
            id: { not: "platform" },
            OR: [
              { subscriptionStatus: "EXPIRED" },
              {
                plan: "PRO",
                OR: [
                  { currentPeriodEnd: { lte: now } },
                  { currentPeriodEnd: null, subscriptionExpiry: { lte: now } },
                  { currentPeriodEnd: null, subscriptionExpiry: null },
                ],
              },
            ],
          },
        }),
        prisma.sale.aggregate({
          where: { organization: { id: { not: "platform" } } },
          _sum: { totalAmount: true },
        }),
        prisma.sale.aggregate({
          where: {
            organization: { id: { not: "platform" } },
            paymentMethod: { in: ["CARD", "MOBILE_MONEY"] },
            paymentStatus: "PAID",
            paymentReference: { not: null },
          },
          _sum: { totalAmount: true },
        }),
        prisma.organization.findMany({
          where: { id: { not: "platform" } },
          orderBy: { createdAt: "desc" },
          take: 8,
          select: { id: true, organizationName: true, createdAt: true, plan: true },
        }),
        getPlanConfig(),
      ]);
    res.status(200).json({
      status: "success",
      data: {
        totalStores,
        totalBranches,
        activeSubscriptions,
        trialStores,
        expiredSubscriptions,
        monthlyRecurringRevenue: activeSubscriptions * config.proMonthlyPrice,
        grossSales: sales._sum.totalAmount ?? 0,
        grossPaystackSales: paystackSales._sum.totalAmount ?? 0,
        recentSignups,
      },
    });
  } catch (err: any) {
    res.status(500).json({ status: "failed", message: err.message });
  }
};

const getStores = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
    const [stores, salesByOrganization, paystackSalesByOrganization] = await Promise.all([
      prisma.organization.findMany({
      where: {
        id: { not: "platform" },
        ...(search
          ? {
              OR: [
                { organizationName: { contains: search, mode: "insensitive" as const } },
                { contact: { contains: search, mode: "insensitive" as const } },
                { users: { some: { email: { contains: search, mode: "insensitive" as const }, role: "OWNER" as const } } },
              ],
            }
          : {}),
      },
      orderBy: { createdAt: "desc" },
      take: 100,
      include: {
        branches: { select: { id: true, name: true, isActive: true } },
        users: { where: { role: "OWNER" }, select: { name: true, email: true, avatarUrl: true }, take: 1 },
        _count: { select: { products: true } },
        },
      }),
      prisma.sale.groupBy({
        by: ["organizationId"],
        where: { organization: { id: { not: "platform" } } },
        _sum: { totalAmount: true },
      }),
      prisma.sale.groupBy({
        by: ["organizationId"],
        where: {
          organization: { id: { not: "platform" } },
          paymentMethod: { in: ["CARD", "MOBILE_MONEY"] },
          paymentStatus: "PAID",
          paymentReference: { not: null },
        },
        _sum: { totalAmount: true },
      }),
    ]);
    res.status(200).json({
      status: "success",
      data: stores.map((store) => ({
        id: store.id,
        name: store.organizationName,
        location: store.location,
        contact: store.contact,
        owner: store.users[0] ?? null,
        plan: store.plan,
        subscriptionStatus: store.subscriptionStatus,
        trialEnd: store.trialEnd,
        subscriptionExpiry: store.subscriptionExpiry,
        isSuspended: store.isSuspended,
        createdAt: store.createdAt,
        branchCount: store.branches.length,
        branches: store.branches,
        productCount: store._count.products,
        totalSales: salesByOrganization.find((row) => row.organizationId === store.id)?._sum.totalAmount ?? 0,
        paystackSales: paystackSalesByOrganization.find((row) => row.organizationId === store.id)?._sum.totalAmount ?? 0,
        approvalStatus: store.approvalStatus,
        approvalSmsSentAt: store.approvalSmsSentAt,
        approvalSmsError: store.approvalSmsError,
      })),
    });
  } catch (err: any) {
    res.status(500).json({ status: "failed", message: err.message });
  }
};

const getApprovals = async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const organizations = await prisma.organization.findMany({
      where: { id: { not: "platform" }, approvalStatus: { in: ["PENDING", "REJECTED"] } },
      orderBy: { createdAt: "asc" },
      include: {
        users: {
          where: { role: "OWNER" },
          select: { id: true, name: true, email: true, avatarUrl: true, createdAt: true },
          take: 1,
        },
        branches: { select: { id: true, name: true, location: true, isMainBranch: true } },
      },
    });
    return res.status(200).json({ status: "success", data: organizations });
  } catch (error) {
    console.error("Could not load pending organizations:", error);
    return res.status(500).json({ status: "failed", message: "Could not load pending organizations" });
  }
};

const getWithdrawals = async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const withdrawals = await prisma.withdrawalRequest.findMany({
      orderBy: { requestedAt: "desc" },
      take: 200,
      include: { organization: { select: { id: true, organizationName: true } } },
    });
    return res.status(200).json({ status: "success", data: withdrawals });
  } catch (error) {
    console.error("Could not load withdrawal requests:", error);
    return res.status(500).json({ status: "failed", message: "Could not load withdrawal requests" });
  }
};

const updateWithdrawal = async (req: AuthenticatedRequest, res: Response) => {
  const requestedStatus = req.body.status as WithdrawalStatus;
  const validStatuses: WithdrawalStatus[] = ["PENDING", "APPROVED", "PROCESSING", "PAID", "REJECTED"];
  if (!validStatuses.includes(requestedStatus)) {
    return res.status(400).json({ status: "failed", message: "Invalid withdrawal status" });
  }
  const adminNote = typeof req.body.adminNote === "string" ? req.body.adminNote.trim() : undefined;
  const transferReference = typeof req.body.transferReference === "string"
    ? req.body.transferReference.trim()
    : undefined;
  if (adminNote && adminNote.length > 500) {
    return res.status(400).json({ status: "failed", message: "Admin note must be 500 characters or fewer" });
  }
  if (transferReference && transferReference.length > 120) {
    return res.status(400).json({ status: "failed", message: "Transfer reference must be 120 characters or fewer" });
  }

  try {
    const withdrawalId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const updated = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "WithdrawalRequest" WHERE "id" = ${withdrawalId} FOR UPDATE`;
      const current = await tx.withdrawalRequest.findUnique({ where: { id: withdrawalId } });
      if (!current) throw new Error("WITHDRAWAL_NOT_FOUND");
      const allowedNext: Record<WithdrawalStatus, WithdrawalStatus[]> = {
        PENDING: ["APPROVED", "REJECTED"],
        APPROVED: ["PROCESSING", "REJECTED"],
        PROCESSING: ["PAID"],
        PAID: [],
        REJECTED: [],
      };
      if (!allowedNext[current.status].includes(requestedStatus)) {
        throw new Error("INVALID_WITHDRAWAL_TRANSITION");
      }
      const withdrawal = await tx.withdrawalRequest.update({
        where: { id: current.id },
        data: {
          status: requestedStatus,
          ...(adminNote !== undefined ? { adminNote: adminNote || null } : {}),
          ...(transferReference !== undefined ? { transferReference: transferReference || null } : {}),
          ...(requestedStatus === "PAID" || requestedStatus === "REJECTED" ? { processedAt: new Date() } : {}),
        },
      });
      const owner = await tx.user.findUnique({
        where: { id: current.requestedById },
        select: { id: true },
      });
      const notification = await tx.notification.create({
        data: {
          organizationId: current.organizationId,
          userId: owner?.id ?? null,
          type: "WITHDRAWAL",
          title: `Payout ${requestedStatus.toLowerCase()}`,
          message: `Your withdrawal request for GHS ${(current.amountPesewas / 100).toFixed(2)} is now ${requestedStatus.toLowerCase()}.${adminNote ? ` Admin note: ${adminNote}` : ""}`,
          link: "/payouts",
        },
        select: { id: true },
      });
      return { withdrawal, notificationId: notification.id };
    });
    emitOrganizationUpdate(updated.withdrawal.organizationId, { branchId: null, entities: ["withdrawals", "notifications"] });
    void dispatchPushNotifications([updated.notificationId]).catch((error) => {
      console.error("Dispatching payout status notification failed:", error);
    });
    return res.status(200).json({ status: "success", data: updated.withdrawal });
  } catch (error) {
    if (error instanceof Error && error.message === "WITHDRAWAL_NOT_FOUND") {
      return res.status(404).json({ status: "failed", message: "Withdrawal request not found" });
    }
    if (error instanceof Error && error.message === "INVALID_WITHDRAWAL_TRANSITION") {
      return res.status(409).json({ status: "failed", message: "That withdrawal status change is not allowed" });
    }
    console.error("Could not update withdrawal request:", error);
    return res.status(500).json({ status: "failed", message: "Could not update withdrawal request" });
  }
};

const updateStore = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { id } = req.params as { id: string };
    const current = await prisma.organization.findUnique({
      where: { id },
      select: { id: true, trialEnd: true, subscriptionExpiry: true },
    });
    if (!current || current.id === "platform") return res.status(404).json({ status: "failed", message: "Store not found" });
    const data: {
      plan?: "FREE" | "PRO";
      subscriptionStatus?: "ACTIVE" | "INACTIVE" | "EXPIRED";
      subscriptionExpiry?: Date;
      currentPeriodEnd?: Date;
      trialEnd?: Date;
      isSuspended?: boolean;
    } = {};
    if (typeof req.body.suspended === "boolean") data.isSuspended = req.body.suspended;
    if (req.body.grantPro === true) {
      const periodEnd = new Date();
      periodEnd.setMonth(periodEnd.getMonth() + 1);
      data.plan = "PRO";
      data.subscriptionStatus = "ACTIVE";
      data.subscriptionExpiry = periodEnd;
      data.currentPeriodEnd = periodEnd;
      data.isSuspended = false;
    }
    if (Number.isInteger(req.body.extendTrialDays) && req.body.extendTrialDays > 0) {
      const base = current.trialEnd && current.trialEnd > new Date() ? current.trialEnd : new Date();
      data.trialEnd = new Date(base.getTime() + req.body.extendTrialDays * 86400000);
    }
    if (!Object.keys(data).length) {
      return res.status(400).json({ status: "failed", message: "No valid store action provided" });
    }
    const updated = await prisma.organization.update({ where: { id }, data });
    emitPlatformUpdate(["stores", "subscriptions", "trials"]);
    res.status(200).json({ status: "success", data: updated });
  } catch (err: any) {
    res.status(500).json({ status: "failed", message: err.message });
  }
};

const getConfig = async (_req: AuthenticatedRequest, res: Response) => {
  try {
    res.status(200).json({ status: "success", data: await getPlanConfig() });
  } catch (err: any) {
    res.status(500).json({ status: "failed", message: err.message });
  }
};

const updateConfig = async (req: AuthenticatedRequest, res: Response) => {
  try {
    const fields = ["proMonthlyPrice", "freeProductLimit", "freeBranchLimit", "freeStaffLimit", "proBranchLimit", "proStaffLimit", "trialLengthDays"] as const;
    const data: Record<string, number | null> = {};
    for (const field of fields) {
      if (req.body[field] === undefined) continue;
      const value = req.body[field];
      if (value !== null && (!Number.isFinite(value) || value < 0 || (field !== "proMonthlyPrice" && !Number.isInteger(value)))) {
        return res.status(400).json({ status: "failed", message: `Invalid value for ${field}` });
      }
      data[field] = value;
    }
    if (!Object.keys(data).length) return res.status(400).json({ status: "failed", message: "No configuration values provided" });
    const config = await prisma.platformConfig.upsert({
      where: { id: "global" },
      create: { id: "global", ...data },
      update: data,
    });
    emitPlatformUpdate(["config", "subscriptions"]);
    res.status(200).json({ status: "success", data: config });
  } catch (err: any) {
    res.status(500).json({ status: "failed", message: err.message });
  }
};

export default {
  getOverview,
  getApprovals,
  getStores,
  updateStore,
  getWithdrawals,
  updateWithdrawal,
  getConfig,
  updateConfig,
};
