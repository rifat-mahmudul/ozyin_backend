import { Request, RequestHandler } from "express";

import { HTTP_STATUS } from "../constants/http-status.constants.js";
import { UserRole, UserStatus } from "../generated/prisma/client.js";
import { prisma } from "../lib/prisma.js";
import {
  ACCESS_TOKEN_COOKIE,
  CSRF_HEADER_NAME,
  CSRF_TOKEN_COOKIE,
  REFRESH_TOKEN_COOKIE,
  verifyAccessToken,
  verifyCsrfTokenMatch,
} from "../modules/auth/auth.tokens.js";
import { ApiError } from "../utils/ApiError.js";
import { catchAsync } from "../utils/catchAsync.js";

const SAFE_HTTP_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const extractAccessToken = (
  req: Request,
): { token: string; method: "bearer" | "cookie" } | null => {
  const authHeader = req.headers.authorization;

  if (authHeader?.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token) {
      return { token, method: "bearer" };
    }
  }

  const cookieToken = req.cookies?.[ACCESS_TOKEN_COOKIE] as string | undefined;
  if (cookieToken) {
    return { token: cookieToken, method: "cookie" };
  }

  return null;
};

const assertValidCsrf = (req: Request): void => {
  const cookieCsrf = req.cookies?.[CSRF_TOKEN_COOKIE] as string | undefined;
  const headerCsrf = req.get(CSRF_HEADER_NAME);

  if (!verifyCsrfTokenMatch(cookieCsrf, headerCsrf)) {
    throw new ApiError(
      HTTP_STATUS.FORBIDDEN,
      "Invalid or missing CSRF token.",
    );
  }
};

/**
 * Enforces double-submit CSRF check on state-changing requests authenticated via cookies.
 */
export const requireCsrfIfCookieAuth: RequestHandler = (req, _res, next) => {
  if (SAFE_HTTP_METHODS.has(req.method)) {
    return next();
  }

  const bearerToken = req.headers.authorization?.startsWith("Bearer ")
    ? req.headers.authorization.slice(7).trim()
    : "";
  const hasAuthCookies = Boolean(
    req.cookies?.[ACCESS_TOKEN_COOKIE] || req.cookies?.[REFRESH_TOKEN_COOKIE],
  );

  if (!bearerToken && hasAuthCookies) {
    assertValidCsrf(req);
  }

  next();
};

/**
 * Enforces CSRF for cookie-only endpoints (refresh/logout) regardless of Bearer header presence.
 */
export const requireCsrfForCookieEndpoint: RequestHandler = (
  req,
  _res,
  next,
) => {
  if (SAFE_HTTP_METHODS.has(req.method)) {
    return next();
  }

  const hasAuthCookies = Boolean(
    req.cookies?.[ACCESS_TOKEN_COOKIE] || req.cookies?.[REFRESH_TOKEN_COOKIE],
  );

  if (hasAuthCookies) {
    assertValidCsrf(req);
  }

  next();
};

export const requireAuth: RequestHandler = catchAsync(async (req, _res, next) => {
  const extracted = extractAccessToken(req);

  if (!extracted) {
    throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required.");
  }

  req.authMethod = extracted.method;

  if (extracted.method === "cookie" && !SAFE_HTTP_METHODS.has(req.method)) {
    assertValidCsrf(req);
  }

  const payload = verifyAccessToken(extracted.token);

  const user = await prisma.user.findUnique({
    where: { id: payload.sub },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      role: true,
      status: true,
      tokenVersion: true,
    },
  });

  if (!user) {
    throw new ApiError(
      HTTP_STATUS.UNAUTHORIZED,
      "Invalid authentication session.",
    );
  }

  if (user.status !== UserStatus.ACTIVE) {
    throw new ApiError(
      HTTP_STATUS.FORBIDDEN,
      "Your account is not active.",
    );
  }

  if (user.tokenVersion !== payload.tokenVersion) {
    throw new ApiError(
      HTTP_STATUS.UNAUTHORIZED,
      "Invalid authentication session.",
    );
  }

  req.user = user;
  next();
});

export const optionalAuth: RequestHandler = catchAsync(
  async (req, _res, next) => {
    const extracted = extractAccessToken(req);
    if (!extracted) {
      return next();
    }

    try {
      const payload = verifyAccessToken(extracted.token);
      const user = await prisma.user.findUnique({
        where: { id: payload.sub },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          role: true,
          status: true,
          tokenVersion: true,
        },
      });

      if (
        user &&
        user.status === UserStatus.ACTIVE &&
        user.tokenVersion === payload.tokenVersion
      ) {
        req.authMethod = extracted.method;
        req.user = user;
      }
    } catch {
      // Ignore expired/invalid optional credentials so guest flows remain unaffected.
    }

    next();
  },
);

export const requireRole = (...allowedRoles: UserRole[]): RequestHandler => {
  return (req, _res, next) => {
    if (!req.user) {
      return next(
        new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required."),
      );
    }

    if (!allowedRoles.includes(req.user.role)) {
      return next(
        new ApiError(
          HTTP_STATUS.FORBIDDEN,
          "You do not have permission to perform this action.",
        ),
      );
    }

    next();
  };
};
