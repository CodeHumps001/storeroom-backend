import { Request, Response } from "express";
import prisma from "../lib/prisma";
import { AuthenticatedRequest } from "../middleware/authMiddleware";
import { checkProductLimit } from "../lib/checkLimit";
import { generateBarcode } from "../lib/barcodeGenerator";
import { emitOrganizationUpdate } from "../lib/realtime";

//1: createProduct
const createProduct = async (req: AuthenticatedRequest, res: Response) => {
  try {
    if (!req.user) {
      return res
        .status(401)
        .json({ status: "failed", message: "Unauthorized" });
    }

    // Check product limit for FREE users
    const limitError = await checkProductLimit(req.user.organizationId, res);
    if (limitError) return; // Response already sent, stop execution

    const { name, categoryId } = req.body;
    const requestedBarcode =
      typeof req.body.barcode === "string"
        ? req.body.barcode.trim().replace(/[\r\n]/g, "")
        : "";
    const barcode = requestedBarcode || (await generateBarcode());

    if (barcode) {
      const duplicate = await prisma.product.findFirst({
        where: { barcode, organizationId: req.user.organizationId },
        select: { id: true, name: true },
      });
      if (duplicate) {
        return res.status(409).json({
          status: "failed",
          message: `Barcode "${barcode}" already belongs to "${duplicate.name}"`,
        });
      }
    }
    const costPrice = parseFloat(req.body.costPrice);
    const sellingPrice = parseFloat(req.body.sellingPrice);
    const quantity = parseInt(req.body.quantity);
    const imageUrl = (req as any).file?.path;

    const createProduct = await prisma.$transaction(async (tx) => {
      const created = await tx.product.create({
        data: {
          name,
          costPrice,
          sellingPrice,
          quantity,
          barcode,
          categoryId,
          organizationId: req.user!.organizationId,
          ...(imageUrl && { imageUrl }),
        },
      });
      const branches = await tx.branch.findMany({
        where: { organizationId: req.user!.organizationId, isActive: true },
        select: { id: true, isMainBranch: true },
      });
      const activeBranchId = req.header("x-branch-id");
      const selectedBranchId =
        activeBranchId && activeBranchId !== "all"
          ? activeBranchId
          : req.user!.branchId ?? branches.find((branch) => branch.isMainBranch)?.id;
      if (
        selectedBranchId &&
        !branches.some((branch) => branch.id === selectedBranchId)
      ) {
        throw new Error("Select an accessible active branch before adding stock");
      }
      if (branches.length) {
        await tx.branchStock.createMany({
          data: branches.map((branch) => ({
            productId: created.id,
            branchId: branch.id,
            quantity: branch.id === selectedBranchId ? quantity : 0,
          })),
        });
      }
      return created;
    });

    emitOrganizationUpdate(req.user.organizationId, {
      branchId: null,
      entities: ["inventory", "dashboard", "reports"],
    });
    res.status(201).json({
      status: "success",
      message: "product created succesffuly",
      data: createProduct,
    });
  } catch (err: any) {
    if (err?.code === "P2002") {
      return res.status(409).json({
        status: "failed",
        message: "This barcode belongs to another product",
      });
    }
    return res.status(500).json({ status: "failed", message: err.message });
  }
};

//2: get Products
const getProducts = async (req: AuthenticatedRequest, res: Response) => {
  try {
    if (!req.user) {
      return res
        .status(401)
        .json({ status: "failed", message: "Unauthorized" });
    }

    const requestedBranchId =
      (typeof req.query.branchId === "string" ? req.query.branchId : req.header("x-branch-id")) ??
      req.user.branchId;
    const allBranches = requestedBranchId === "all" && req.user.allBranchesAccess;
    const branch = !allBranches && requestedBranchId
      ? await prisma.branch.findFirst({
          where: {
            id: requestedBranchId,
            organizationId: req.user.organizationId,
            isActive: true,
            ...(req.user.allBranchesAccess ? {} : { id: req.user.branchId ?? "__none__" }),
          },
          select: { id: true },
        })
      : allBranches
        ? null
        : await prisma.branch.findFirst({
          where: {
            organizationId: req.user.organizationId,
            isMainBranch: true,
            ...(req.user.allBranchesAccess ? {} : { id: req.user.branchId ?? "__none__" }),
          },
          select: { id: true },
        });
    if (!branch && !allBranches) {
      return res.status(403).json({ status: "failed", message: "No accessible branch selected" });
    }

    const products = await prisma.product.findMany({
      where: { organizationId: req.user.organizationId },
      include: {
        category: { select: { name: true } },
        branchStocks: {
          ...(branch ? { where: { branchId: branch.id } } : {}),
          select: { quantity: true },
        },
      },
    });
    res.status(200).json({
      status: "success",
      data: products.map(({ branchStocks, ...product }) => ({
        ...product,
        quantity: allBranches
          ? branchStocks.reduce((sum, stock) => sum + stock.quantity, 0)
          : branchStocks[0]?.quantity ?? 0,
      })),
    });
  } catch (err: any) {
    return res.status(500).json({ status: "failed", message: err.message });
  }
};

//3: getProduct
const getProduct = async (req: AuthenticatedRequest, res: Response) => {
  try {
    if (!req.user) {
      return res
        .status(401)
        .json({ status: "failed", message: "Unauthorized" });
    }

    const { id } = req.params as { id: string };

    const products = await prisma.product.findUnique({
      where: { id, organizationId: req.user.organizationId },
      include: { branchStocks: { include: { branch: { select: { id: true, name: true, isActive: true, isMainBranch: true } } } } },
    });

    if (!products) {
      return res
        .status(404)
        .json({ status: "failed", message: "Product not found" });
    }

    const activeBranchId = req.header("x-branch-id") || req.user.branchId;
    const accessibleStocks = products.branchStocks.filter((stock) =>
      stock.branch.isActive &&
      (req.user!.allBranchesAccess || stock.branch.id === req.user!.branchId),
    );
    const productQuantity =
      activeBranchId === "all" && req.user.allBranchesAccess
        ? accessibleStocks.reduce((total, stock) => total + stock.quantity, 0)
        : accessibleStocks.find((stock) =>
            activeBranchId
              ? stock.branch.id === activeBranchId
              : stock.branch.isMainBranch,
          )?.quantity ?? products.quantity;

    res.status(200).json({
      status: "success",
      data: {
        ...products,
        quantity: productQuantity,
      },
    });
  } catch (err: any) {
    return res.status(500).json({ status: "failed", message: err.message });
  }
};

//4: updateProduct
const updateProduct = async (req: AuthenticatedRequest, res: Response) => {
  try {
    if (!req.user) {
      return res
        .status(401)
        .json({ status: "failed", message: "Unauthorized" });
    }

    const { id } = req.params as { id: string };
    const { name } = req.body;
    const barcode =
      typeof req.body.barcode === "string"
        ? req.body.barcode.trim().replace(/[\r\n]/g, "") || null
        : undefined;
    if (barcode) {
      const duplicate = await prisma.product.findFirst({
        where: { barcode, organizationId: req.user.organizationId },
        select: { id: true, name: true },
      });
      if (duplicate && duplicate.id !== id) {
        return res.status(409).json({
          status: "failed",
          message: `Barcode "${barcode}" already belongs to "${duplicate.name}"`,
        });
      }
    }
    const costPrice = parseFloat(req.body.costPrice);
    const sellingPrice = parseFloat(req.body.sellingPrice);
    const quantity = parseInt(req.body.quantity);
    const imageUrl = (req as any).file?.path;
    const requestedBranchId = req.header("x-branch-id") || req.user.branchId;
    if (Number.isInteger(quantity) && requestedBranchId === "all") {
      return res.status(400).json({
        status: "failed",
        message: "Select one branch before changing stock quantity",
      });
    }
    const updateProduct = await prisma.$transaction(async (tx) => {
      const updated = await tx.product.update({
        where: { id, organizationId: req.user!.organizationId },
        data: {
          name,
          costPrice,
          sellingPrice,
          ...(barcode !== undefined && { barcode }),
          ...(imageUrl && { imageUrl }),
        },
      });
      const branch = await tx.branch.findFirst({
        where: {
          organizationId: req.user!.organizationId,
          isActive: true,
          ...(requestedBranchId
            ? {
                id: requestedBranchId,
                ...(req.user!.allBranchesAccess ? {} : { id: req.user!.branchId ?? "__none__" }),
              }
            : { isMainBranch: true }),
        },
        select: { id: true },
      });
      if (Number.isInteger(quantity) && branch) {
        await tx.branchStock.upsert({
          where: { productId_branchId: { productId: id, branchId: branch.id } },
          create: { productId: id, branchId: branch.id, quantity },
          update: { quantity },
        });
      } else if (Number.isInteger(quantity)) {
        throw new Error("Select an accessible active branch before changing stock quantity");
      }
      return updated;
    });
    emitOrganizationUpdate(req.user.organizationId, {
      branchId: null,
      entities: ["inventory", "dashboard", "reports"],
    });
    res.status(200).json({
      status: "success",
      data: updateProduct,
      message: "Product updated successfuly",
    });
  } catch (err: any) {
    if (err?.code === "P2002") {
      return res.status(409).json({
        status: "failed",
        message: "This barcode belongs to another product",
      });
    }
    return res.status(500).json({ status: "failed", message: err.message });
  }
};

//5: deleteProduct

const deleteProduct = async (req: AuthenticatedRequest, res: Response) => {
  try {
    if (!req.user) {
      return res
        .status(401)
        .json({ status: "failed", message: "Unauthorized" });
    }

    const { id } = req.params as { id: string };

    const salesCount = await prisma.saleItem.count({
      where: { productId: id },
    });
    if (salesCount > 0) {
      return res.status(400).json({
        status: "failed",
        message: "Cannot delete a product that has sales history",
      });
    }

    const updateProduct = await prisma.product.delete({
      where: { id, organizationId: req.user.organizationId },
    });
    emitOrganizationUpdate(req.user.organizationId, {
      branchId: null,
      entities: ["inventory", "dashboard", "reports"],
    });
    res.status(200).json({
      status: "success",
      data: updateProduct,
      message: "Product deleted successfully",
    });
  } catch (err: any) {
    return res.status(500).json({ status: "failed", message: err.message });
  }
};

const getProductByBarcode = async (
  req: AuthenticatedRequest,
  res: Response,
) => {
  try {
    if (!req.user) {
      return res
        .status(401)
        .json({ status: "failed", message: "Unauthorized" });
    }
    const { barcode: rawBarcode } = req.params as { barcode: string };
    const barcode = rawBarcode.trim().replace(/[\r\n]/g, "");
    if (!barcode) {
      return res.status(400).json({
        status: "failed",
        message: "Barcode is required",
      });
    }
    const product = await prisma.product.findFirst({
      where: {
        organizationId: req.user.organizationId,
        barcode,
      },

      include: {
        category: {
          select: { name: true },
        },
      },
    });

    if (!product) {
      return res
        .status(404)
        .json({ status: "failed", message: "product not found" });
    }

    res.status(200).json({ status: "success", data: product });
  } catch (err: any) {
    return res.status(500).json({ status: "failed", message: err.message });
  }
};

export default {
  createProduct,
  getProduct,
  getProducts,
  updateProduct,
  deleteProduct,
  getProductByBarcode,
};