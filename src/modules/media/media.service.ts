import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { v2 as cloudinary, UploadApiResponse } from "cloudinary";

import { env } from "../../config/env.config.js";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { ApiError } from "../../utils/ApiError.js";
import { MediaFolder } from "./media.validation.js";

export const MAX_IMAGE_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_VIDEO_FILE_SIZE_BYTES = 50 * 1024 * 1024; // 50 MB

export const UPLOADS_ROOT_DIR = path.resolve(process.cwd(), "uploads");

export const ALLOWED_IMAGE_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
]);

export const ALLOWED_VIDEO_MIME_TYPES = new Set([
  "video/mp4",
  "video/webm",
  "video/quicktime",
]);

export interface UploadedImageResult {
  mediaType: "IMAGE" | "VIDEO";
  url: string;
  publicId: string;
  width: number;
  height: number;
  format: string;
  bytes: number;
  storage: "cloudinary" | "local";
}

export interface UploadImageInput {
  buffer: Buffer;
  mimetype: string;
  folder: MediaFolder;
  kind?: "auto" | "image" | "video";
  baseUrl?: string;
}

const isJpeg = (buf: Buffer): boolean =>
  buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;

const isPng = (buf: Buffer): boolean =>
  buf.length >= 8 &&
  buf[0] === 0x89 &&
  buf[1] === 0x50 &&
  buf[2] === 0x4e &&
  buf[3] === 0x47 &&
  buf[4] === 0x0d &&
  buf[5] === 0x0a &&
  buf[6] === 0x1a &&
  buf[7] === 0x0a;

const isWebp = (buf: Buffer): boolean =>
  buf.length >= 12 &&
  buf.subarray(0, 4).toString("ascii") === "RIFF" &&
  buf.subarray(8, 12).toString("ascii") === "WEBP";

const isAvif = (buf: Buffer): boolean => {
  if (buf.length < 12) return false;
  if (buf.subarray(4, 8).toString("ascii") !== "ftyp") return false;
  const brand = buf.subarray(8, 12).toString("ascii");
  return brand === "avif" || brand === "avis";
};

const isWebm = (buf: Buffer): boolean =>
  buf.length >= 4 &&
  buf[0] === 0x1a &&
  buf[1] === 0x45 &&
  buf[2] === 0xdf &&
  buf[3] === 0xa3;

const isIsoBmffVideo = (buf: Buffer): boolean => {
  if (buf.length < 12) return false;
  // Standard ftyp box or wide/moov atom in QuickTime MOV
  const box = buf.subarray(4, 8).toString("ascii");
  return box === "ftyp" || box === "wide" || box === "moov" || box === "mdat";
};

const MIME_TO_EXTENSION: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
};

export const validateImageBuffer = (
  buffer: Buffer,
  mimetype: string,
): void => {
  if (!ALLOWED_IMAGE_MIME_TYPES.has(mimetype)) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Unsupported image format. Allowed formats: JPEG, PNG, WebP, AVIF.",
    );
  }

  if (buffer.length === 0 || buffer.length > MAX_IMAGE_FILE_SIZE_BYTES) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Image must be between 1 byte and 5MB.",
    );
  }

  const matchesSignature =
    (mimetype === "image/jpeg" && isJpeg(buffer)) ||
    (mimetype === "image/png" && isPng(buffer)) ||
    (mimetype === "image/webp" && isWebp(buffer)) ||
    (mimetype === "image/avif" && isAvif(buffer));

  if (!matchesSignature) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Image file content does not match its declared MIME type.",
    );
  }
};

export const validateVideoBuffer = (
  buffer: Buffer,
  mimetype: string,
): void => {
  if (!ALLOWED_VIDEO_MIME_TYPES.has(mimetype)) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Unsupported video format. Allowed formats: MP4, WebM, MOV.",
    );
  }

  if (buffer.length === 0 || buffer.length > MAX_VIDEO_FILE_SIZE_BYTES) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Video must be between 1 byte and 50MB.",
    );
  }

  const matchesSignature =
    (mimetype === "video/webm" && isWebm(buffer)) ||
    ((mimetype === "video/mp4" || mimetype === "video/quicktime") &&
      isIsoBmffVideo(buffer));

  if (!matchesSignature) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Video file content does not match its declared MIME type.",
    );
  }
};

const isCloudinaryConfigured = (): boolean =>
  Boolean(
    env.CLOUDINARY_CLOUD_NAME &&
      env.CLOUDINARY_API_KEY &&
      env.CLOUDINARY_API_SECRET,
  );

const configureCloudinary = (): void => {
  cloudinary.config({
    cloud_name: env.CLOUDINARY_CLOUD_NAME,
    api_key: env.CLOUDINARY_API_KEY,
    api_secret: env.CLOUDINARY_API_SECRET,
    secure: true,
  });
};

const storeVerifiedMediaBuffer = async (
  input: UploadImageInput,
  mediaType: "IMAGE" | "VIDEO",
): Promise<UploadedImageResult> => {
  const isVideo = mediaType === "VIDEO";
  const format = MIME_TO_EXTENSION[input.mimetype] ?? "bin";

  if (isCloudinaryConfigured()) {
    configureCloudinary();
    const targetFolder = `${env.CLOUDINARY_BASE_FOLDER}/${input.folder}`;

    const uploaded = await new Promise<UploadApiResponse>((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        {
          folder: targetFolder,
          resource_type: isVideo ? "video" : "image",
          ...(isVideo
            ? { eager: [{ quality: "auto" }] }
            : { quality: "auto", fetch_format: "auto" }),
        },
        (error, result) => {
          if (error || !result) {
            return reject(
              new ApiError(
                HTTP_STATUS.SERVICE_UNAVAILABLE,
                "Failed to upload media to Cloudinary.",
              ),
            );
          }
          resolve(result);
        },
      );

      stream.end(input.buffer);
    });

    return {
      mediaType,
      url: uploaded.secure_url,
      publicId: uploaded.public_id,
      width: uploaded.width ?? 0,
      height: uploaded.height ?? 0,
      format: uploaded.format || format,
      bytes: uploaded.bytes,
      storage: "cloudinary",
    };
  }

  const folderDir = path.resolve(UPLOADS_ROOT_DIR, input.folder);
  await fs.mkdir(folderDir, { recursive: true });

  const filename = `${randomUUID()}.${format}`;
  const targetPath = path.resolve(folderDir, filename);
  if (!targetPath.startsWith(`${UPLOADS_ROOT_DIR}${path.sep}`)) {
    throw new ApiError(HTTP_STATUS.BAD_REQUEST, "Invalid media upload path.");
  }

  await fs.writeFile(targetPath, input.buffer);

  const origin = (
    input.baseUrl ?? `http://localhost:${env.PORT}`
  ).replace(/\/+$/, "");

  return {
    mediaType,
    url: `${origin}/uploads/${input.folder}/${filename}`,
    publicId: `local/${input.folder}/${filename}`,
    width: 0,
    height: 0,
    format,
    bytes: input.buffer.length,
    storage: "local",
  };
};

export const mediaService = {
  async uploadMedia(input: UploadImageInput): Promise<UploadedImageResult> {
    const isVideo = ALLOWED_VIDEO_MIME_TYPES.has(input.mimetype);
    const isImage = ALLOWED_IMAGE_MIME_TYPES.has(input.mimetype);

    if (input.kind === "image" && !isImage) {
      throw new ApiError(
        HTTP_STATUS.BAD_REQUEST,
        "Only image files (JPEG, PNG, WebP, AVIF) are accepted for this field.",
      );
    }
    if (input.kind === "video" && !isVideo) {
      throw new ApiError(
        HTTP_STATUS.BAD_REQUEST,
        "Only video files (MP4, WebM, MOV) are accepted for this upload.",
      );
    }

    if (!isVideo) {
      return this.uploadImage(input);
    }

    validateVideoBuffer(input.buffer, input.mimetype);
    return storeVerifiedMediaBuffer(input, "VIDEO");
  },

  async uploadImage(input: UploadImageInput): Promise<UploadedImageResult> {
    validateImageBuffer(input.buffer, input.mimetype);
    return storeVerifiedMediaBuffer(input, "IMAGE");
  },

  async deleteImage(
    publicId: string,
    resourceType: "image" | "video" = "image",
  ): Promise<void> {
    if (publicId.startsWith("local/")) {
      const relative = publicId.slice("local/".length);
      const targetPath = path.resolve(UPLOADS_ROOT_DIR, relative);
      if (!targetPath.startsWith(`${UPLOADS_ROOT_DIR}${path.sep}`)) {
        throw new ApiError(
          HTTP_STATUS.BAD_REQUEST,
          "Invalid local media publicId.",
        );
      }
      await fs.unlink(targetPath).catch(() => undefined);
      return;
    }

    const prefix = `${env.CLOUDINARY_BASE_FOLDER}/`;
    if (!publicId.startsWith(prefix)) {
      throw new ApiError(
        HTTP_STATUS.BAD_REQUEST,
        "Invalid media publicId for this application.",
      );
    }

    if (!isCloudinaryConfigured()) {
      throw new ApiError(
        HTTP_STATUS.SERVICE_UNAVAILABLE,
        "Cloudinary media storage is not configured.",
      );
    }

    configureCloudinary();
    await cloudinary.uploader.destroy(publicId, {
      resource_type: resourceType,
    });
  },
};
