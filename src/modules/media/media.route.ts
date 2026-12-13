import { RequestHandler, Router } from "express";
import multer from "multer";

import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { UserRole } from "../../generated/prisma/client.js";
import { requireAuth, requireRole } from "../../middlewares/auth.middleware.js";
import { publicMutationRateLimiter } from "../../middlewares/rateLimit.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.middleware.js";
import { ApiError } from "../../utils/ApiError.js";
import {
  deleteImageController,
  uploadAvatarController,
  uploadImageController,
} from "./media.controller.js";
import {
  ALLOWED_IMAGE_MIME_TYPES,
  ALLOWED_VIDEO_MIME_TYPES,
  MAX_IMAGE_FILE_SIZE_BYTES,
  MAX_VIDEO_FILE_SIZE_BYTES,
} from "./media.service.js";
import { deleteImageSchema, uploadImageSchema } from "./media.validation.js";

const buildUploader = (allowVideo: boolean) =>
  multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: allowVideo ? MAX_VIDEO_FILE_SIZE_BYTES : MAX_IMAGE_FILE_SIZE_BYTES,
      files: 1,
    },
    fileFilter: (_req, file, cb) => {
      const allowed = allowVideo
        ? ALLOWED_IMAGE_MIME_TYPES.has(file.mimetype) ||
          ALLOWED_VIDEO_MIME_TYPES.has(file.mimetype)
        : ALLOWED_IMAGE_MIME_TYPES.has(file.mimetype);
      if (!allowed) {
        return cb(
          new ApiError(
            HTTP_STATUS.BAD_REQUEST,
            allowVideo
              ? "Unsupported file format. Allowed images: JPEG, PNG, WebP, AVIF. Allowed videos: MP4, WebM, MOV."
              : "Unsupported image format. Allowed images: JPEG, PNG, WebP, AVIF.",
          ),
        );
      }
      cb(null, true);
    },
  }).fields([
    { name: "image", maxCount: 1 },
    { name: "file", maxCount: 1 },
  ]);

const uploadImageOnly = buildUploader(false);
const uploadMediaAny = buildUploader(true);

const dynamicMediaUploadMiddleware: RequestHandler = (req, res, next) => {
  const kind = (req.query?.kind as string | undefined) ?? "auto";
  if (kind === "image") {
    uploadImageOnly(req, res, next);
    return;
  }
  uploadMediaAny(req, res, next);
};

const router = Router();

router.post(
  "/avatar",
  requireAuth,
  publicMutationRateLimiter,
  uploadImageOnly,
  uploadAvatarController,
);

router.post(
  "/upload",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(uploadImageSchema),
  dynamicMediaUploadMiddleware,
  uploadImageController,
);

router.delete(
  "/",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(deleteImageSchema),
  deleteImageController,
);

export default router;
