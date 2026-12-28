import express from "express";
import withdrawalController from "../controllers/withdrawalController";
import { authMIddleware } from "../middleware/authMiddleware";
import restrictTo from "../middleware/restrict";

const router = express.Router();
router.use(authMIddleware, restrictTo("OWNER"));
router.get("/", withdrawalController.getWithdrawals);
router.post("/", withdrawalController.createWithdrawal);

export default router;
