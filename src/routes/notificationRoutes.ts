import express from "express";
import notificationController from "../controllers/notificationController";
import { authMIddleware } from "../middleware/authMiddleware";

const router = express.Router();
router.use(authMIddleware);
router.get("/push/vapid-public-key", notificationController.getPushPublicKey);
router.post("/push/subscriptions", notificationController.subscribeToPush);
router.delete("/push/subscriptions", notificationController.unsubscribeFromPush);
router.get("/", notificationController.getNotifications);
router.patch("/read-all", notificationController.markRead);
router.patch("/:id/read", notificationController.markRead);

export default router;
