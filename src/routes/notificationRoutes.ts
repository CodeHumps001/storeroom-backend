import express from "express";
import notificationController from "../controllers/notificationController";
import { authMIddleware } from "../middleware/authMiddleware";

const router = express.Router();
router.use(authMIddleware);
router.get("/", notificationController.getNotifications);
router.patch("/read-all", notificationController.markRead);
router.patch("/:id/read", notificationController.markRead);

export default router;
