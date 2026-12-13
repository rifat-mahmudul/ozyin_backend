import { rateLimit } from "express-rate-limit";
import { env } from "../config/env.config.js";
import { HTTP_STATUS } from "../constants/http-status.constants.js";

export const apiRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,

  limit: (req) => {
    const isRead = req.method === "GET" || req.method === "HEAD";
    if (env.NODE_ENV === "production") {
      return isRead ? 600 : 150;
    }
    return isRead ? 2000 : 1000;
  },

  skip: (req) =>
    req.path === "/health" ||
    req.path === "/payments/bkash/execute" ||
    req.path === "/payments/bkash/cancel",

  standardHeaders: "draft-8",
  legacyHeaders: false,

  message: {
    success: false,
    message: "Too many requests. Please try again later.",
  },

  handler: (_req, res) => {
    res.status(HTTP_STATUS.TOO_MANY_REQUESTS).json({
      success: false,
      message: "Too many requests. Please try again later.",
    });
  },
});

export const publicMutationRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: env.NODE_ENV === "production" ? 30 : 300,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(HTTP_STATUS.TOO_MANY_REQUESTS).json({
      success: false,
      message: "Too many submissions from this IP. Please slow down.",
    });
  },
});
