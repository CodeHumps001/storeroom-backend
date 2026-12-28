import { Response } from "express";
import prisma from "../lib/prisma";
import { AuthenticatedRequest } from "../middleware/authMiddleware";
import { getBranchScope } from "../lib/branchScope";
import { getWebPushPublicKey, isValidPushEndpoint } from "../lib/webPush";

const getPushPublicKey = (_req: AuthenticatedRequest, res: Response) => {
  try {
    res.status(200).json({
      status: "success",
      data: { publicKey: getWebPushPublicKey() },
    });
  } catch {
    res.status(503).json({
      status: "failed",
      message: "System notifications are not configured on the server",
    });
  }
};

const subscribeToPush = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ status: "failed", message: "Unauthorized" });
  const subscription = req.body?.subscription;
  const endpoint = subscription?.endpoint;
  const p256dh = subscription?.keys?.p256dh;
  const auth = subscription?.keys?.auth;
  if (
    typeof endpoint !== "string" ||
    !isValidPushEndpoint(endpoint) ||
    typeof p256dh !== "string" ||
    !p256dh ||
    typeof auth !== "string" ||
    !auth
  ) {
    return res.status(400).json({ status: "failed", message: "A valid browser push subscription is required" });
  }

  try {
    const hasAllBranchScope = req.user.allBranchesAccess || req.user.role === "SUPER_ADMIN";
    const branchId = req.user.role === "SUPER_ADMIN"
      ? null
      : hasAllBranchScope
      ? typeof req.body.branchId === "string" && req.body.branchId !== "all"
        ? req.body.branchId
        : null
      : req.user.branchId ?? null;
    if (!hasAllBranchScope && !branchId) {
      return res.status(403).json({ status: "failed", message: "Branch access denied" });
    }
    if (branchId) {
      const branch = await prisma.branch.findFirst({
        where: {
          id: branchId,
          organizationId: req.user.organizationId,
          isActive: true,
        },
        select: { id: true },
      });
      if (!branch) return res.status(403).json({ status: "failed", message: "Branch access denied" });
    }

    const existing = await prisma.webPushSubscription.findUnique({
      where: { endpoint },
      select: { id: true, organizationId: true, userId: true },
    });
    if (
      existing &&
      (existing.organizationId !== req.user.organizationId ||
        existing.userId !== req.user.userId)
    ) {
      return res.status(409).json({ status: "failed", message: "This browser subscription is already associated with another account" });
    }

    await prisma.webPushSubscription.upsert({
      where: { endpoint },
      create: {
        endpoint,
        p256dh,
        auth,
        organizationId: req.user.organizationId,
        userId: req.user.userId,
        branchId,
      },
      update: { p256dh, auth, branchId },
    });
    return res.status(200).json({ status: "success", message: "System notifications enabled" });
  } catch (err) {
    console.error("Registering web push subscription failed:", err);
    return res.status(500).json({ status: "failed", message: "Could not enable system notifications" });
  }
};

const unsubscribeFromPush = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ status: "failed", message: "Unauthorized" });
  const endpoint = req.body?.endpoint;
  if (typeof endpoint !== "string" || !isValidPushEndpoint(endpoint)) {
    return res.status(400).json({ status: "failed", message: "A valid browser push endpoint is required" });
  }
  try {
    await prisma.webPushSubscription.deleteMany({
      where: {
        endpoint,
        organizationId: req.user.organizationId,
        userId: req.user.userId,
      },
    });
    return res.status(200).json({ status: "success", message: "System notifications disabled" });
  } catch (err) {
    console.error("Removing web push subscription failed:", err);
    return res.status(500).json({ status: "failed", message: "Could not disable system notifications" });
  }
};

const getNotifications = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ status: "failed", message: "Unauthorized" });
  try {
    const branchScope = req.user.role === "SUPER_ADMIN"
      ? { branchId: null, allBranches: true }
      : getBranchScope(req);
    if (!branchScope) return res.status(403).json({ status: "failed", message: "Branch access denied" });
    const where = {
      organizationId: req.user.organizationId,
      OR: [{ userId: null }, { userId: req.user.userId }],
    };
    const [notifications, unreadCount] = await Promise.all([
      prisma.notification.findMany({
        where: branchScope.branchId
          ? { ...where, branchId: branchScope.branchId }
          : where,
        orderBy: { createdAt: "desc" },
        take: 30,
        include: { branch: { select: { name: true } } },
      }),
      prisma.notification.count({
        where: {
          organizationId: req.user.organizationId,
          isRead: false,
          OR: [{ userId: null }, { userId: req.user.userId }],
          ...(branchScope.branchId ? { branchId: branchScope.branchId } : {}),
        },
      }),
    ]);
    res.status(200).json({ status: "success", data: notifications, unreadCount });
  } catch (err: any) {
    res.status(500).json({ status: "failed", message: err.message });
  }
};

const markRead = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ status: "failed", message: "Unauthorized" });
  try {
    const id = typeof req.params.id === "string" ? req.params.id : null;
    const branchScope = req.user.role === "SUPER_ADMIN"
      ? { branchId: null, allBranches: true }
      : getBranchScope(req);
    if (!branchScope) return res.status(403).json({ status: "failed", message: "Branch access denied" });
    await prisma.notification.updateMany({
      where: {
        organizationId: req.user.organizationId,
        OR: [{ userId: null }, { userId: req.user.userId }],
        ...(branchScope.branchId ? { branchId: branchScope.branchId } : {}),
        ...(id ? { id } : { isRead: false }),
      },
      data: { isRead: true },
    });
    res.status(200).json({ status: "success", message: "Notifications updated" });
  } catch (err: any) {
    res.status(500).json({ status: "failed", message: err.message });
  }
};

export default {
  getNotifications,
  markRead,
  getPushPublicKey,
  subscribeToPush,
  unsubscribeFromPush,
};
