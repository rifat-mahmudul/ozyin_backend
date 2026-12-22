
import { ErrorRequestHandler } from "express";
import { MulterError } from "multer";
import { ZodError } from "zod";
import { Prisma } from "../generated/prisma/client.js";

import { env } from "../config/env.config.js";
import { ApiError } from "../utils/ApiError.js";
import { HTTP_STATUS } from "../constants/http-status.constants.js";
import { logger } from "../lib/logger.js";

export const globalErrorHandler: ErrorRequestHandler = (
  error,
  req,
  res,
  _next,
) => {
  let statusCode: number = HTTP_STATUS.INTERNAL_SERVER_ERROR;
  let message = "Internal Server Error";
  let errors: unknown;

  if (error instanceof ApiError) {
    statusCode = error.statusCode;
    message = error.message;
  } else if (error instanceof ZodError) {
    statusCode = HTTP_STATUS.BAD_REQUEST;
    errors = error.issues.map((issue) => ({
      field: issue.path.join("."),
      message: issue.message,
    }));
    message = error.issues[0]?.message || "Please check your input and try again.";
  } else if (
    error instanceof Prisma.PrismaClientKnownRequestError
  ) {
    switch (error.code) {
      case "P2002":
        statusCode = HTTP_STATUS.CONFLICT;
        message = "A record with this value already exists";
        break;

      case "P2025":
        statusCode = HTTP_STATUS.NOT_FOUND;
        message = "Requested record not found";
        break;

      case "P2003":
        statusCode = HTTP_STATUS.BAD_REQUEST;
        message = "Invalid relation reference";
        break;

      case "P2023":
        statusCode = HTTP_STATUS.BAD_REQUEST;
        message = "Invalid identifier format";
        break;

      default:
        statusCode = HTTP_STATUS.INTERNAL_SERVER_ERROR;
        message = "Database operation failed";
    }
  } else if (error instanceof MulterError) {
    statusCode = HTTP_STATUS.BAD_REQUEST;
    message =
      error.code === "LIMIT_FILE_SIZE"
        ? "Uploaded file is too large"
        : error.message;
  } else if (
    error instanceof SyntaxError &&
    "type" in error &&
    error.type === "entity.parse.failed"
  ) {
    statusCode = HTTP_STATUS.BAD_REQUEST;
    message = "Invalid JSON request body";
  }

  const isUnexpectedError =
    statusCode >= HTTP_STATUS.INTERNAL_SERVER_ERROR;

  // Log unexpected errors with their stack trace.
  if (isUnexpectedError) {
    logger.error(
      {
        err: error,
        method: req.method,
        url: req.originalUrl,
      },
      "Unexpected server error",
    );
  } else {
    logger.warn(
      {
        method: req.method,
        url: req.originalUrl,
        statusCode,
        message,
      },
      "Request error",
    );
  }

  res.status(statusCode).json({
    success: false,
    message,
    ...(errors !== undefined && { errors }),
    ...(env.NODE_ENV === "development" && {
      stack: error instanceof Error ? error.stack : undefined,
    }),
  });
};
