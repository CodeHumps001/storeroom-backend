import express from "express";
import superAdminController from "../controllers/superAdminController";
import { authMIddleware } from "../middleware/authMiddleware";
import restrictTo from "../middleware/restrict";
import authController from "../controllers/authController";

const router = express.Router();
router.use(authMIddleware, restrictTo("SUPER_ADMIN"));
router.get("/overview", superAdminController.getOverview);
router.get("/approvals", superAdminController.getApprovals);
router.patch("/approvals/:id", authController.approveOrganization);
router.post("/approvals/:id/retry-sms", authController.retryApprovalSms);
router.get("/stores", superAdminController.getStores);
router.get("/withdrawals", superAdminController.getWithdrawals);
router.patch("/withdrawals/:id", superAdminController.updateWithdrawal);
router.patch("/stores/:id", superAdminController.updateStore);
router.get("/config", superAdminController.getConfig);
router.patch("/config", superAdminController.updateConfig);

export default router;
