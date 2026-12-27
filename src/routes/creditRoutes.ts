import express from "express";
import creditController from "../controllers/creditController";
import { authMIddleware } from "../middleware/authMiddleware";
import restrictTo from "../middleware/restrict";
import gatingFeature from "../middleware/requirePro";

const router = express.Router();

router.post(
  "/",
  authMIddleware,
  gatingFeature,
  restrictTo("OWNER"),
  creditController.createCredit,
);
router.get("/", authMIddleware, gatingFeature, creditController.getCredits);
router.patch(
  "/:id/payment",
  authMIddleware,
  gatingFeature,
  restrictTo("OWNER"),
  creditController.recordPayment,
);
router.delete(
  "/:id",
  authMIddleware,
  gatingFeature,
  restrictTo("OWNER"),
  creditController.deleteCredit,
);

export default router;
