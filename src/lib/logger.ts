import pino from "pino";
import { env } from "../config/env.config.js";

export const logger = pino({
  level: env.NODE_ENV === "development" ? "debug" : "info",

  redact: {
    paths: [
      "req.headers.authorization",
      "req.headers.cookie",
      'req.headers["set-cookie"]',
      'req.headers["x-csrf-token"]',
      'res.headers["set-cookie"]',
      "password",
      "*.password",
      "otp",
      "*.otp",
      "accessToken",
      "*.accessToken",
      "refreshToken",
      "*.refreshToken",
      "csrfToken",
      "*.csrfToken",
    ],
    censor: "[REDACTED]",
  },
});
