import { AuthenticatedRequest } from "../middleware/authMiddleware";

export function getBranchScope(req: AuthenticatedRequest) {
  if (!req.user) return null;
  const requested = req.header("x-branch-id");
  if (requested === "all") {
    return req.user.allBranchesAccess
      ? { branchId: null, allBranches: true }
      : null;
  }
  if (requested && !req.user.allBranchesAccess && requested !== req.user.branchId) {
    return null;
  }
  const branchId = requested || req.user.branchId || null;
  if (!branchId && !req.user.allBranchesAccess) return null;
  return { branchId, allBranches: req.user.allBranchesAccess && !branchId };
}
