import { Response } from "express";
import prisma from "../lib/prisma";
import { AuthenticatedRequest } from "../middleware/authMiddleware";
import { getBranchScope } from "../lib/branchScope";
import { emitOrganizationUpdate } from "../lib/realtime";

// Create credit
const createCredit = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ status: "failed", message: "Unauthorized" });
  }
  try {
    const branchScope = getBranchScope(req);
    if (!branchScope) return res.status(403).json({ status: "failed", message: "Branch access denied" });
    const { customerName, customerPhone, amount, note } = req.body;

    if (!customerName || !amount) {
      return res.status(400).json({
        status: "failed",
        message: "Customer name and amount are required",
      });
    }

    const branchId = branchScope.branchId ?? (await prisma.branch.findFirst({
      where: { organizationId: req.user.organizationId, isMainBranch: true, isActive: true },
      select: { id: true },
    }))?.id;
    if (!branchId) return res.status(400).json({ status: "failed", message: "An active branch is required" });
    const credit = await prisma.credit.create({
      data: {
        customerName,
        customerPhone,
        amount: parseFloat(amount),
        note,
        organizationId: req.user.organizationId,
        branchId,
      },
    });

    emitOrganizationUpdate(req.user.organizationId, {
      branchId,
      entities: ["credits", "dashboard", "reports"],
    });
    res.status(201).json({
      status: "success",
      message: "Credit record created successfully",
      data: credit,
    });
  } catch (err: any) {
    res.status(500).json({ status: "failed", message: err.message });
  }
};

// Get all credits
const getCredits = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ status: "failed", message: "Unauthorized" });
  }
  try {
    const branchScope = getBranchScope(req);
    if (!branchScope) return res.status(403).json({ status: "failed", message: "Branch access denied" });
    const credits = await prisma.credit.findMany({
      where: {
        organizationId: req.user.organizationId,
        ...(branchScope.branchId ? { branchId: branchScope.branchId } : {}),
      },
      orderBy: { createdAt: "desc" },
    });

    const totalOwed = credits
      .filter((c) => !c.isPaid)
      .reduce((sum, c) => sum + (c.amount - c.amountPaid), 0);

    res.status(200).json({
      status: "success",
      data: credits,
      meta: {
        total: credits.length,
        unpaid: credits.filter((c) => !c.isPaid).length,
        totalOwed,
      },
    });
  } catch (err: any) {
    res.status(500).json({ status: "failed", message: err.message });
  }
};

// Record a payment
const recordPayment = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ status: "failed", message: "Unauthorized" });
  }
  try {
    const branchScope = getBranchScope(req);
    if (!branchScope) return res.status(403).json({ status: "failed", message: "Branch access denied" });
    const { id } = req.params as { id: string };
    const { amountPaid } = req.body;

    const credit = await prisma.credit.findUnique({
      where: { id, organizationId: req.user.organizationId },
    });

    if (!credit) {
      return res
        .status(404)
        .json({ status: "failed", message: "Credit record not found" });
    }
    if (branchScope.branchId && credit.branchId !== branchScope.branchId) {
      return res.status(404).json({ status: "failed", message: "Credit record not found" });
    }

    const newAmountPaid = credit.amountPaid + parseFloat(amountPaid);
    const isPaid = newAmountPaid >= credit.amount;

    const updated = await prisma.credit.update({
      where: { id },
      data: {
        amountPaid: newAmountPaid,
        isPaid,
      },
    });

    emitOrganizationUpdate(req.user.organizationId, {
      branchId: credit.branchId,
      entities: ["credits", "dashboard", "reports"],
    });
    res.status(200).json({
      status: "success",
      message: isPaid ? "Credit fully paid!" : "Payment recorded",
      data: updated,
    });
  } catch (err: any) {
    res.status(500).json({ status: "failed", message: err.message });
  }
};

// Delete credit
const deleteCredit = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ status: "failed", message: "Unauthorized" });
  }
  try {
    const branchScope = getBranchScope(req);
    if (!branchScope) return res.status(403).json({ status: "failed", message: "Branch access denied" });
    const { id } = req.params as { id: string };

    const credit = await prisma.credit.findUnique({
      where: { id, organizationId: req.user.organizationId },
    });

    if (!credit) {
      return res
        .status(404)
        .json({ status: "failed", message: "Credit record not found" });
    }
    if (branchScope.branchId && credit.branchId !== branchScope.branchId) {
      return res.status(404).json({ status: "failed", message: "Credit record not found" });
    }

    await prisma.credit.delete({ where: { id } });

    emitOrganizationUpdate(req.user.organizationId, {
      branchId: credit.branchId,
      entities: ["credits", "dashboard", "reports"],
    });
    res.status(200).json({
      status: "success",
      message: "Credit record deleted",
    });
  } catch (err: any) {
    res.status(500).json({ status: "failed", message: err.message });
  }
};

export default { createCredit, getCredits, recordPayment, deleteCredit };
