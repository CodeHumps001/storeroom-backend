import { Response } from "express";
import prisma from "../lib/prisma";
import { AuthenticatedRequest } from "../middleware/authMiddleware";
import { checkBranchLimit } from "../lib/checkLimit";
import { emitOrganizationUpdate } from "../lib/realtime";

const getBranches = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ status: "failed", message: "Unauthorized" });
  try {
    const branches = await prisma.branch.findMany({
      where: {
        organizationId: req.user.organizationId,
        isActive: true,
        ...(req.user.allBranchesAccess ? {} : { id: req.user.branchId ?? "__none__" }),
      },
      orderBy: [{ isMainBranch: "desc" }, { createdAt: "asc" }],
    });
    res.status(200).json({ status: "success", data: branches });
  } catch (err: any) {
    res.status(500).json({ status: "failed", message: err.message });
  }
};

const createBranch = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ status: "failed", message: "Unauthorized" });
  try {
    const limitError = await checkBranchLimit(req.user.organizationId);
    if (limitError) return res.status(403).json({ status: "failed", message: limitError });
    const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
    const location = typeof req.body.location === "string" ? req.body.location.trim() : "";
    const phone = typeof req.body.phone === "string" ? req.body.phone.trim() : null;
    if (!name || !location) {
      return res.status(400).json({ status: "failed", message: "Branch name and location are required" });
    }

    const branch = await prisma.$transaction(async (tx) => {
      const created = await tx.branch.create({
        data: { organizationId: req.user!.organizationId, name, location, phone },
      });
      const products = await tx.product.findMany({
        where: { organizationId: req.user!.organizationId },
        select: { id: true },
      });
      if (products.length) {
        await tx.branchStock.createMany({
          data: products.map((product) => ({
            productId: product.id,
            branchId: created.id,
            quantity: 0,
          })),
        });
      }
      return created;
    });
    emitOrganizationUpdate(req.user.organizationId, {
      branchId: null,
      entities: ["branches", "inventory", "dashboard"],
    });
    res.status(201).json({ status: "success", data: branch });
  } catch (err: any) {
    if (err?.code === "P2002") {
      return res.status(409).json({ status: "failed", message: "A branch with this name already exists" });
    }
    res.status(500).json({ status: "failed", message: err.message });
  }
};

const updateBranch = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ status: "failed", message: "Unauthorized" });
  try {
    const { id } = req.params as { id: string };
    const existing = await prisma.branch.findFirst({
      where: { id, organizationId: req.user.organizationId },
    });
    if (!existing) return res.status(404).json({ status: "failed", message: "Branch not found" });
    if (existing.isMainBranch && req.body.isActive === false) {
      return res.status(400).json({ status: "failed", message: "The main branch cannot be deactivated" });
    }
    const data: { name?: string; location?: string; phone?: string | null; isActive?: boolean } = {};
    if (typeof req.body.name === "string" && req.body.name.trim()) data.name = req.body.name.trim();
    if (typeof req.body.location === "string" && req.body.location.trim()) data.location = req.body.location.trim();
    if (typeof req.body.phone === "string" || req.body.phone === null) data.phone = req.body.phone?.trim() || null;
    if (typeof req.body.isActive === "boolean") data.isActive = req.body.isActive;
    const updated = await prisma.branch.update({ where: { id }, data });
    emitOrganizationUpdate(req.user.organizationId, {
      branchId: null,
      entities: ["branches", "dashboard"],
    });
    res.status(200).json({ status: "success", data: updated });
  } catch (err: any) {
    if (err?.code === "P2002") {
      return res.status(409).json({ status: "failed", message: "A branch with this name already exists" });
    }
    res.status(500).json({ status: "failed", message: err.message });
  }
};

const assignStaff = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ status: "failed", message: "Unauthorized" });
  try {
    const { userId } = req.params as { userId: string };
    const branchId = req.body.branchId === null ? null : String(req.body.branchId ?? "");
    const staff = await prisma.user.findFirst({
      where: { id: userId, organizationId: req.user.organizationId },
    });
    if (!staff) return res.status(404).json({ status: "failed", message: "Staff member not found" });
    if (staff.role === "OWNER" && branchId) {
      return res.status(400).json({ status: "failed", message: "Owners use all-branches access" });
    }
    if (!branchId && staff.role !== "BRANCH_MANAGER") {
      return res.status(400).json({ status: "failed", message: "Assign this staff member to a branch" });
    }
    if (branchId) {
      const branch = await prisma.branch.findFirst({
        where: { id: branchId, organizationId: req.user.organizationId, isActive: true },
        select: { id: true },
      });
      if (!branch) return res.status(400).json({ status: "failed", message: "Invalid branch" });
    }
    const updated = await prisma.user.update({
      where: { id: userId },
      data: { branchId, allBranchesAccess: !branchId },
      select: { id: true, name: true, branchId: true, allBranchesAccess: true },
    });
    res.status(200).json({ status: "success", data: updated });
  } catch (err: any) {
    res.status(500).json({ status: "failed", message: err.message });
  }
};

const getStock = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ status: "failed", message: "Unauthorized" });
  try {
    const { id } = req.params as { id: string };
    const branch = await prisma.branch.findFirst({
      where: {
        id,
        organizationId: req.user.organizationId,
        ...(req.user.allBranchesAccess ? {} : { id: req.user.branchId ?? "__none__" }),
      },
      select: { id: true },
    });
    if (!branch) return res.status(404).json({ status: "failed", message: "Branch not found" });
    const stock = await prisma.branchStock.findMany({
      where: { branchId: branch.id },
      include: { product: { include: { category: { select: { name: true } } } } },
      orderBy: { product: { name: "asc" } },
    });
    res.status(200).json({ status: "success", data: stock });
  } catch (err: any) {
    res.status(500).json({ status: "failed", message: err.message });
  }
};

const transferStock = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) return res.status(401).json({ status: "failed", message: "Unauthorized" });
  try {
    const { productId, fromBranchId, toBranchId, quantity } = req.body ?? {};
    if (!Number.isInteger(quantity) || quantity <= 0 || fromBranchId === toBranchId) {
      return res.status(400).json({ status: "failed", message: "Choose two different branches and a positive whole quantity" });
    }
    const [fromBranch, toBranch, product] = await Promise.all([
      prisma.branch.findFirst({ where: { id: fromBranchId, organizationId: req.user.organizationId, isActive: true } }),
      prisma.branch.findFirst({ where: { id: toBranchId, organizationId: req.user.organizationId, isActive: true } }),
      prisma.product.findFirst({ where: { id: productId, organizationId: req.user.organizationId }, select: { id: true } }),
    ]);
    if (!fromBranch || !toBranch || !product) {
      return res.status(400).json({ status: "failed", message: "Product or branch not found" });
    }
    const transfer = await prisma.$transaction(async (tx) => {
      const source = await tx.branchStock.findUnique({
        where: { productId_branchId: { productId, branchId: fromBranchId } },
      });
      if (!source || source.quantity < quantity) throw new Error("Not enough stock in the source branch");
      await tx.branchStock.update({
        where: { productId_branchId: { productId, branchId: fromBranchId } },
        data: { quantity: { decrement: quantity } },
      });
      await tx.branchStock.upsert({
        where: { productId_branchId: { productId, branchId: toBranchId } },
        create: { productId, branchId: toBranchId, quantity },
        update: { quantity: { increment: quantity } },
      });
      return tx.stockTransfer.create({
        data: { productId, fromBranchId, toBranchId, quantity, createdById: req.user!.userId },
      });
    });
    emitOrganizationUpdate(req.user.organizationId, {
      branchId: null,
      entities: ["inventory", "dashboard", "reports"],
    });
    res.status(201).json({ status: "success", data: transfer });
  } catch (err: any) {
    res.status(err.message === "Not enough stock in the source branch" ? 400 : 500)
      .json({ status: "failed", message: err.message });
  }
};

export default { getBranches, createBranch, updateBranch, assignStaff, getStock, transferStock };
