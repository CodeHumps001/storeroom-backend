import { v2 as cloudinary } from "cloudinary";
import { CloudinaryStorage } from "multer-storage-cloudinary";
import multer from "multer";

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

const storage = new CloudinaryStorage({
  cloudinary,
  params: {
    folder: "storeroom/products",
    allowed_formats: ["jpg", "jpeg", "png", "webp"],
  } as any,
});

const brandingStorage = new CloudinaryStorage({
  cloudinary,
  params: {
    folder: "storeroom/organization-branding",
    allowed_formats: ["jpg", "jpeg", "png", "webp"],
  } as any,
});

const avatarStorage = new CloudinaryStorage({
  cloudinary,
  params: {
    folder: "storeroom/user-avatars",
    allowed_formats: ["jpg", "jpeg", "png", "webp"],
  } as any,
});

export const upload = multer({ storage });
export const brandingUpload = multer({
  storage: brandingStorage,
  limits: { fileSize: 5 * 1024 * 1024, files: 5 },
  fileFilter: (_req, file, callback) => {
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.mimetype)) {
      return callback(new Error("Upload a JPEG, PNG, or WebP image."));
    }
    callback(null, true);
  },
});
export const avatarUpload = multer({
  storage: avatarStorage,
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, callback) => {
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.mimetype)) {
      return callback(new Error("Upload a JPEG, PNG, or WebP profile image."));
    }
    callback(null, true);
  },
});
export default cloudinary;
