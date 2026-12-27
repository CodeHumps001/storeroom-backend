import { Response, NextFunction } from "express";
import { AuthenticatedRequest } from "./authMiddleware";
import { getOrganizationEntitlements } from "../lib/subscription";

const gatingFeature = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
) => {
  try {
    if (!req.user) {
      return res
        .status(401)
        .json({ status: "failed", message: "Unauthorized" });
    }
    const organizationId = req.user.organizationId;
    const entitlements = await getOrganizationEntitlements(organizationId);
    if (entitlements.suspended) {
      return res.status(403).json({ status: "failed", message: "This store is suspended." });
    }
    if (!entitlements.pro) {
      return res.status(403).json({
        status: "failed",
        message: "Please upgrade to continue using this feature",
      });
    }

    next();
  } catch (err: any) {
    return res.status(500).json({ status: "failed", message: err.message });
  }
};

export default gatingFeature;
