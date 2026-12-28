import express, { RequestHandler } from "express";
import multer from "multer";
import organizationController from "../controllers/organizationController";
import { authMIddleware } from "../middleware/authMiddleware";
import restrictTo from "../middleware/restrict";
import { brandingUpload } from "../lib/cloudinary";

const router = express.Router();

const handleUploadErrors = (middleware: RequestHandler): RequestHandler =>
  (req, res, next) => {
    middleware(req, res, (error) => {
      if (!error) return next();
      if (error instanceof multer.MulterError) {
        const message =
          error.code === "LIMIT_FILE_SIZE"
            ? "Each image must be 5 MB or smaller"
            : "The uploaded files do not meet the upload limits";
        return res.status(400).json({ status: "failed", message });
      }
      if (error instanceof Error && error.message === "Upload a JPEG, PNG, or WebP image.") {
        return res.status(400).json({ status: "failed", message: error.message });
      }
      return res.status(502).json({
        status: "failed",
        message: "Image storage could not save the upload. Please try again.",
      });
    });
  };

router.patch(
  "/",
  authMIddleware,
  restrictTo("OWNER"),
  organizationController.updateOrganization,
);

router.put(
  "/branding/logo",
  authMIddleware,
  restrictTo("OWNER"),
  handleUploadErrors(brandingUpload.single("logo")),
  organizationController.updateLogo,
);
router.delete(
  "/branding/logo",
  authMIddleware,
  restrictTo("OWNER"),
  organizationController.removeLogo,
);
router.put(
  "/branding/shop-images",
  authMIddleware,
  restrictTo("OWNER"),
  handleUploadErrors(brandingUpload.array("images", 5)),
  organizationController.replaceShopImages,
);
router.delete(
  "/branding/shop-images",
  authMIddleware,
  restrictTo("OWNER"),
  organizationController.removeShopImages,
);

export default router;
