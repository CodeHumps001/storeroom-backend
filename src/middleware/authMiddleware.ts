import { Response, Request, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { Role } from "@prisma/client";
import prisma from "../lib/prisma";

export interface AuthenticatedRequest extends Request {
  user?: {
    userId: string;
    organizationId: string;
    role: Role;
    branchId?: string | null;
    allBranchesAccess: boolean;
  };
}

export const authMIddleware = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
) => {
  let decoded: {
    userId: string;
    organizationId: string;
    role: Role;
    branchId?: string | null;
    allBranchesAccess?: boolean;
  };
  try {
    //1: read token from header
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res
        .status(401)
        .json({ status: "failed", message: "token not found" });
    }
    const token = authHeader.split(" ")[1];

    decoded = jwt.verify(token, process.env.JWT_SECRET as string) as typeof decoded;
  } catch (err) {
    return res
      .status(401)
      .json({ status: "failed", message: "Invalid or expired token" });
  }

  let organization: { isSuspended: boolean; approvalStatus: "PENDING" | "APPROVED" | "REJECTED" } | null;
  try {
    organization = await prisma.organization.findUnique({
      where: { id: decoded.organizationId },
      select: { isSuspended: true, approvalStatus: true },
    });
  } catch (err) {
    console.error("Authentication organization lookup failed:", err);
    return res
      .status(500)
      .json({ status: "failed", message: "Authentication service unavailable" });
  }
  if (!organization) {
    return res.status(401).json({ status: "failed", message: "Store not found" });
  }
  if (organization.approvalStatus !== "APPROVED" && decoded.role !== "SUPER_ADMIN") {
    return res.status(403).json({
      status: "failed",
      message: organization.approvalStatus === "REJECTED"
        ? "This organization was not approved. Contact Storeroom support for assistance."
        : "Your organization is awaiting admin approval.",
    });
  }
  if (organization.isSuspended && decoded.role !== "SUPER_ADMIN") {
    return res.status(403).json({ status: "failed", message: "This store is suspended. Contact Storeroom support." });
  }

  req.user = {
    userId: decoded.userId,
    organizationId: decoded.organizationId,
    role: decoded.role,
    branchId: decoded.branchId ?? null,
    allBranchesAccess: decoded.allBranchesAccess ?? decoded.role === "OWNER",
  };
  return next();
};
