import express from "express";
import insightsController from "../controllers/insightsController";
import { authMIddleware } from "../middleware/authMiddleware";
import restrictTo from "../middleware/restrict";
import gatingFeature from "../middleware/requirePro";

const router = express.Router();

router.post(
  "/ask",
  authMIddleware,
  restrictTo("OWNER", "BRANCH_MANAGER"),
  gatingFeature,
  insightsController.askBusinessQuestion,
);

export default router;
