import { Response } from "express";
import prisma from "../lib/prisma";
import { AuthenticatedRequest } from "../middleware/authMiddleware";
import { emitOrganizationUpdate } from "../lib/realtime";
import { normalizeGhanaPhone } from "../lib/phone";

const updateOrganization = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ status: "failed", message: "Unauthorized" });
  }
  try {
    const { organizationName, location, contact } = req.body;
    const normalizedContact = contact === undefined ? undefined : normalizeGhanaPhone(contact);
    if (contact !== undefined && !normalizedContact) {
      return res.status(400).json({
        status: "failed",
        message: "Enter a valid Ghanaian phone number, such as 0241234567 or +233241234567",
      });
    }
    const updated = await prisma.organization.update({
      where: { id: req.user.organizationId },
      data: { organizationName, location, contact: normalizedContact ?? undefined },
    });
    emitOrganizationUpdate(req.user.organizationId, {
      branchId: null,
      entities: ["organization"],
    });
    res.status(200).json({ status: "success", data: updated });
  } catch (err) {
    res.status(500).json({
      status: "failed",
      message: err instanceof Error ? err.message : "Could not update organization",
    });
  }
};

const updateLogo = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ status: "failed", message: "Unauthorized" });
  }
  const file = (req as AuthenticatedRequest & { file?: Express.Multer.File }).file;
  if (!file?.path) {
    return res.status(400).json({ status: "failed", message: "Select a logo image to upload" });
  }
  try {
    const organization = await prisma.organization.update({
      where: { id: req.user.organizationId },
      data: { logoUrl: file.path },
      select: { logoUrl: true },
    });
    emitOrganizationUpdate(req.user.organizationId, {
      branchId: null,
      entities: ["organization"],
    });
    return res.status(200).json({ status: "success", data: organization });
  } catch (err) {
    return res.status(500).json({
      status: "failed",
      message: err instanceof Error ? err.message : "Could not save organization logo",
    });
  }
};

const removeLogo = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ status: "failed", message: "Unauthorized" });
  }
  try {
    const organization = await prisma.organization.update({
      where: { id: req.user.organizationId },
      data: { logoUrl: null },
      select: { logoUrl: true },
    });
    emitOrganizationUpdate(req.user.organizationId, {
      branchId: null,
      entities: ["organization"],
    });
    return res.status(200).json({ status: "success", data: organization });
  } catch (err) {
    return res.status(500).json({
      status: "failed",
      message: err instanceof Error ? err.message : "Could not remove organization logo",
    });
  }
};

const replaceShopImages = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ status: "failed", message: "Unauthorized" });
  }
  const files = (req as AuthenticatedRequest & { files?: Express.Multer.File[] }).files;
  const imageUrls = files?.map((file) => file.path).filter(Boolean) ?? [];
  if (!imageUrls.length) {
    return res.status(400).json({ status: "failed", message: "Select at least one shop image to upload" });
  }
  try {
    const organization = await prisma.organization.update({
      where: { id: req.user.organizationId },
      data: { shopImageUrls: imageUrls },
      select: { shopImageUrls: true },
    });
    emitOrganizationUpdate(req.user.organizationId, {
      branchId: null,
      entities: ["organization"],
    });
    return res.status(200).json({ status: "success", data: organization });
  } catch (err) {
    return res.status(500).json({
      status: "failed",
      message: err instanceof Error ? err.message : "Could not save shop images",
    });
  }
};

const removeShopImages = async (req: AuthenticatedRequest, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ status: "failed", message: "Unauthorized" });
  }
  try {
    const organization = await prisma.organization.update({
      where: { id: req.user.organizationId },
      data: { shopImageUrls: [] },
      select: { shopImageUrls: true },
    });
    emitOrganizationUpdate(req.user.organizationId, {
      branchId: null,
      entities: ["organization"],
    });
    return res.status(200).json({ status: "success", data: organization });
  } catch (err) {
    return res.status(500).json({
      status: "failed",
      message: err instanceof Error ? err.message : "Could not remove shop images",
    });
  }
};

export default {
  updateOrganization,
  updateLogo,
  removeLogo,
  replaceShopImages,
  removeShopImages,
};
