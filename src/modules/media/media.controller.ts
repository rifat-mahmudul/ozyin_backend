import { RequestHandler } from "express";

import { env } from "../../config/env.config.js";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { ApiError } from "../../utils/ApiError.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { mediaService } from "./media.service.js";
import { DeleteImageInput, UploadImageQuery } from "./media.validation.js";

const resolveRequestOrigin = (
  protocol: string | undefined,
  hostHeader: string | undefined,
): string => {
  const safeProto = protocol === "https" ? "https" : "http";
  if (hostHeader && /^[a-z0-9.-]+(?::\d{1,5})?$/i.test(hostHeader)) {
    return `${safeProto}://${hostHeader}`;
  }
  return `http://localhost:${env.PORT}`;
};

export const uploadImageController: RequestHandler = catchAsync(
  async (req, res) => {
    const filesMap = req.files as
      | Record<string, Express.Multer.File[]>
      | undefined;
    const uploadedFile =
      req.file ?? filesMap?.file?.[0] ?? filesMap?.image?.[0];

    if (!uploadedFile) {
      throw new ApiError(
        HTTP_STATUS.BAD_REQUEST,
        "Media file (image or video) is required.",
      );
    }

    const { query } = res.locals.validated as { query: UploadImageQuery };

    const media = await mediaService.uploadMedia({
      buffer: uploadedFile.buffer,
      mimetype: uploadedFile.mimetype,
      folder: query.folder,
      kind: query.kind,
      baseUrl: resolveRequestOrigin(req.protocol, req.get("host")),
    });

    sendResponse(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: `${media.mediaType === "VIDEO" ? "Video" : "Image"} uploaded successfully.`,
      data: { image: media, media },
    });
  },
);

export const uploadAvatarController: RequestHandler = catchAsync(
  async (req, res) => {
    const filesMap = req.files as
      | Record<string, Express.Multer.File[]>
      | undefined;
    const uploadedFile =
      req.file ?? filesMap?.file?.[0] ?? filesMap?.image?.[0];

    if (!uploadedFile) {
      throw new ApiError(
        HTTP_STATUS.BAD_REQUEST,
        "Avatar image file is required.",
      );
    }

    const media = await mediaService.uploadMedia({
      buffer: uploadedFile.buffer,
      mimetype: uploadedFile.mimetype,
      folder: "avatars",
      kind: "image",
      baseUrl: resolveRequestOrigin(req.protocol, req.get("host")),
    });

    sendResponse(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: "Avatar uploaded successfully.",
      data: { image: media, media },
    });
  },
);

export const deleteImageController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { body } = res.locals.validated as { body: DeleteImageInput };

    await mediaService.deleteImage(body.publicId, body.resourceType);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Media deleted successfully.",
    });
  },
);
