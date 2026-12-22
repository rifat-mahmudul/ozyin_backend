import { RequestHandler } from "express";
import { HTTP_STATUS } from "../constants/http-status.constants.js";

const BLOCKED_PATH_PATTERNS = [
  /\/\.(env|git|hg|svn|htaccess|htpasswd|aws|ssh|docker|npmrc)(\/|$|\?)/i,
  /\.(php|phtml|asp|aspx|jsp|cgi|sql|bak|swp)(\/|$|\?)/i,
  /\/(wp-admin|wp-login|wp-content|wp-includes|xmlrpc\.php|phpmyadmin|pma|adminer|cgi-bin|actuator|server-status|server-info)(\/|$|\?)/i,
];

const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function sanitizeObject(value: unknown, depth = 0): unknown {
  if (depth > 12 || value === null || typeof value !== "object") {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeObject(item, depth + 1));
  }

  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (DANGEROUS_KEYS.has(key)) {
      delete record[key];
      continue;
    }
    record[key] = sanitizeObject(record[key], depth + 1);
  }

  return record;
}

export const scannerPathBlocker: RequestHandler = (req, res, next) => {
  const path = req.originalUrl || req.url || "";
  if (BLOCKED_PATH_PATTERNS.some((pattern) => pattern.test(path))) {
    res.status(HTTP_STATUS.NOT_FOUND).json({
      success: false,
      message: "Not found",
    });
    return;
  }
  next();
};

export const prototypePollutionSanitizer: RequestHandler = (req, _res, next) => {
  if (req.body && typeof req.body === "object") {
    sanitizeObject(req.body);
  }
  next();
};
