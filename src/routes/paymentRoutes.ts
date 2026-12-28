import express from "express";
import paymentController from "../controllers/paymentController";
import { authMIddleware } from "../middleware/authMiddleware";
const router = express.Router();

router.post("/initialize", authMIddleware, paymentController.initializePayment);
router.post("/pos/initialize", authMIddleware, paymentController.initializePosPayment);
router.post("/webhook", paymentController.handleWebhook);

export default router;
