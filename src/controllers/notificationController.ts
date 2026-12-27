import { Response } from "express";
import prisma from "../lib/prisma";
import { AuthenticatedRequest } from "../middleware/authMiddleware";
import { getBranchScope } from "../lib/branchScope";

const getNotifications = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ status: "failed", message: "Unauthorized" });
  try {
    const branchScope = getBranchScope(req);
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
    const branchScope = getBranchScope(req);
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

export default { getNotifications, markRead };
