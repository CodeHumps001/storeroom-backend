import { Request, Response } from "express";
import prisma from "../lib/prisma";
import { AuthenticatedRequest } from "../middleware/authMiddleware";
import { checkProductLimit } from "../lib/checkLimit";
import { generateBarcode } from "../lib/barcodeGenerator";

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
      const duplicate = await prisma.product.findUnique({
        where: { barcode },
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

    const createProduct = await prisma.product.create({
      data: {
        name,
        costPrice,
        sellingPrice,
        quantity,
        barcode,
        categoryId,
        organizationId: req.user.organizationId,
        ...(imageUrl && { imageUrl }),
      },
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

    const products = await prisma.product.findMany({
      where: { organizationId: req.user.organizationId },
      include: {
        category: { select: { name: true } },
      },
    });
    res.status(200).json({ status: "success", data: products });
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
    });

    if (!products) {
      return res
        .status(404)
        .json({ status: "failed", message: "Product not found" });
    }

    res.status(200).json({
      status: "success",
      data: products,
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
      const duplicate = await prisma.product.findUnique({
        where: { barcode },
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
    const updateProduct = await prisma.product.update({
      where: { id, organizationId: req.user.organizationId },
      data: {
        name,
        costPrice,
        sellingPrice,
        quantity,
        ...(barcode !== undefined && { barcode }),
        ...(imageUrl && { imageUrl }),
      },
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