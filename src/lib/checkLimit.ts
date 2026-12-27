import prisma from "./prisma";
import { Response } from "express";
import { getOrganizationEntitlements } from "./subscription";

export async function checkProductLimit(organizationId: string, res: Response) {
  const entitlements = await getOrganizationEntitlements(organizationId);
  if (entitlements.suspended) {
    return res.status(403).json({
      status: "failed",
      message: "This store is suspended. Contact Storeroom support.",
    });
  }
  if (entitlements.productLimit === null) {
    return null;
  }
  const productCount = await prisma.product.count({ where: { organizationId } });
  if (productCount >= entitlements.productLimit) {
    return res.status(403).json({
      status: "failed",
      message: `Free plan limited to ${entitlements.productLimit} products. Upgrade to PRO for unlimited products.`,
      currentCount: productCount,
      limit: entitlements.productLimit,
    });
  }
  return null;
}

export async function checkBranchLimit(organizationId: string) {
  const entitlements = await getOrganizationEntitlements(organizationId);
  if (entitlements.suspended) return "This store is suspended. Contact Storeroom support.";
  if (entitlements.branchLimit === null) return null;
  const count = await prisma.branch.count({ where: { organizationId, isActive: true } });
  return count >= entitlements.branchLimit
    ? `Your current plan allows ${entitlements.branchLimit} branch${entitlements.branchLimit === 1 ? "" : "es"}. Upgrade to PRO to add more.`
    : null;
}

export async function checkStaffLimit(organizationId: string) {
  const entitlements = await getOrganizationEntitlements(organizationId);
  if (entitlements.suspended) return "This store is suspended. Contact Storeroom support.";
  const count = await prisma.user.count({
    where: {
      organizationId,
      ...(entitlements.pro ? { role: { not: "OWNER" } } : {}),
    },
  });
  return count >= entitlements.staffLimit
    ? `Your current plan allows ${entitlements.staffLimit} staff account${entitlements.staffLimit === 1 ? "" : "s"}. Upgrade to PRO to add more.`
    : null;
}
