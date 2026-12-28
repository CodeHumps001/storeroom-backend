import express, { RequestHandler } from "express";
import multer from "multer";
import { authMIddleware } from "../middleware/authMiddleware";
import restrictTo from "../middleware/restrict";
import staffController from "../controllers/staffController";
import { avatarUpload } from "../lib/cloudinary";

const router = express.Router();

const handleAvatarUpload: RequestHandler = (req, res, next) =>
  avatarUpload.single("avatar")(req, res, (error) => {
    if (!error) return next();
    if (error instanceof multer.MulterError) {
      const message =
        error.code === "LIMIT_FILE_SIZE"
          ? "Profile images must be 5 MB or smaller"
          : "The profile image does not meet the upload limits";
      return res.status(400).json({ status: "failed", message });
    }
    if (error instanceof Error && error.message === "Upload a JPEG, PNG, or WebP profile image.") {
      return res.status(400).json({ status: "failed", message: error.message });
    }
    console.error("Staff profile image upload failed:", error);
    return res.status(502).json({
      status: "failed",
      message: "Image storage could not save the profile image. Please try again.",
    });
  });

router.post(
  "/",
  authMIddleware,
  restrictTo("OWNER"),
  staffController.inviteStaff,
);
router.get("/", authMIddleware, staffController.getStaff);
router.put(
  "/:id/avatar",
  authMIddleware,
  restrictTo("OWNER"),
  handleAvatarUpload,
  staffController.updateStaffAvatar,
);
router.delete(
  "/:id",
  authMIddleware,
  restrictTo("OWNER"),
  staffController.deleteStaff,
);

export default router;
