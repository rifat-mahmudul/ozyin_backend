import path from "node:path";
import compression from "compression";
import express, { Application } from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import helmet from "helmet";
import pinoHttp from "pino-http";

import { env } from "../config/env.config.js";
import { API_PREFIX } from "../constants/api.constants.js";
import { HTTP_STATUS } from "../constants/http-status.constants.js";
import { UPLOADS_ROOT_DIR } from "../modules/media/media.service.js";

import apiRoutes from "./routes.js";
import { notFoundHandler } from "../middlewares/notFound.middleware.js";
import { globalErrorHandler } from "../middlewares/error.middleware.js";
import { logger } from "../lib/logger.js";
import { apiRateLimiter } from "../middlewares/rateLimit.middleware.js";
import {
  prototypePollutionSanitizer,
  scannerPathBlocker,
} from "../middlewares/securityGuard.middleware.js";

const app: Application = express();
app.set("trust proxy", env.TRUST_PROXY);

const allowedOrigins = new Set(env.ALLOWED_CORS_ORIGINS);

app.use(scannerPathBlocker);
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
  }),
);
app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.has(origin)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "X-CSRF-Token",
      "x-cart-token",
      "x-support-guest-token",
    ],
  }),
);
app.use(
  compression({
    filter(req, res) {
      if (req.path.endsWith("/notifications/stream")) {
        return false;
      }
      return compression.filter(req, res);
    },
  }),
);
app.use(cookieParser());
app.use(pinoHttp({ logger }));
app.use(express.json({ limit: "1mb" }));
app.use(prototypePollutionSanitizer);
app.use(express.urlencoded({ extended: true, limit: "1mb" }));
app.use(
  "/uploads",
  express.static(path.resolve(UPLOADS_ROOT_DIR), {
    maxAge: "7d",
    dotfiles: "deny",
  }),
);
app.use(API_PREFIX, apiRateLimiter, apiRoutes);

app.get("/", (_req, res) => {
  res.status(HTTP_STATUS.OK).json({
    success: true,
    message: "OZYIN API is running",
  });
});
app.use(notFoundHandler);
app.use(globalErrorHandler);

export default app;
