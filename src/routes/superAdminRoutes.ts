import express from "express";
import superAdminController from "../controllers/superAdminController";
import { authMIddleware } from "../middleware/authMiddleware";
import restrictTo from "../middleware/restrict";

const router = express.Router();
router.use(authMIddleware, restrictTo("SUPER_ADMIN"));
router.get("/overview", superAdminController.getOverview);
router.get("/stores", superAdminController.getStores);
router.patch("/stores/:id", superAdminController.updateStore);
router.get("/config", superAdminController.getConfig);
router.patch("/config", superAdminController.updateConfig);

export default router;
