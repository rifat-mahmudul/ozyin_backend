import { RequestHandler } from "express";
import { ApiError } from "../utils/ApiError.js";
import { HTTP_STATUS } from "../constants/http-status.constants.js";

export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(
    new ApiError(HTTP_STATUS.NOT_FOUND, `Route ${req.originalUrl} not found`),
  );
};
