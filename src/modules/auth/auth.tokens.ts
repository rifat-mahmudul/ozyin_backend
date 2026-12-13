import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { CookieOptions, Response } from "express";
import jwt from "jsonwebtoken";

import { env } from "../../config/env.config.js";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { UserRole } from "../../generated/prisma/client.js";
import { ApiError } from "../../utils/ApiError.js";

export const ACCESS_TOKEN_COOKIE = "OZYIN_access_token";
export const REFRESH_TOKEN_COOKIE = "OZYIN_refresh_token";
export const CSRF_TOKEN_COOKIE = "OZYIN_csrf_token";
export const CSRF_HEADER_NAME = "x-csrf-token";

const JWT_ISSUER = "OZYIN-api";
const ACCESS_AUDIENCE = "OZYIN-client";
const REFRESH_AUDIENCE = "OZYIN-auth";

export interface AccessTokenPayload {
  sub: string;
  role: UserRole;
  tokenVersion: number;
  type: "access";
}

export interface RefreshTokenPayload {
  sub: string;
  jti: string;
  familyId: string;
  type: "refresh";
}

export const signAccessToken = (
  userId: string,
  role: UserRole,
  tokenVersion = 0,
): string => {
  const payload: AccessTokenPayload = {
    sub: userId,
    role,
    tokenVersion,
    type: "access",
  };

  return jwt.sign(payload, env.JWT_ACCESS_SECRET, {
    expiresIn: env.JWT_ACCESS_EXPIRES_IN_SECONDS,
    issuer: JWT_ISSUER,
    audience: ACCESS_AUDIENCE,
  });
};

export const verifyAccessToken = (token: string): AccessTokenPayload => {
  try {
    const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET, {
      issuer: JWT_ISSUER,
      audience: ACCESS_AUDIENCE,
    });

    if (
      typeof decoded === "string" ||
      decoded.type !== "access" ||
      typeof decoded.sub !== "string" ||
      typeof decoded.role !== "string" ||
      typeof decoded.tokenVersion !== "number"
    ) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Invalid access token.");
    }

    return decoded as unknown as AccessTokenPayload;
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }
    throw new ApiError(
      HTTP_STATUS.UNAUTHORIZED,
      "Invalid or expired access token.",
    );
  }
};

export const signRefreshToken = (input: {
  userId: string;
  tokenId: string;
  familyId: string;
}): string => {
  const payload: RefreshTokenPayload = {
    sub: input.userId,
    jti: input.tokenId,
    familyId: input.familyId,
    type: "refresh",
  };

  return jwt.sign(payload, env.JWT_REFRESH_SECRET, {
    expiresIn: env.JWT_REFRESH_EXPIRES_IN_SECONDS,
    issuer: JWT_ISSUER,
    audience: REFRESH_AUDIENCE,
  });
};

export const verifyRefreshToken = (token: string): RefreshTokenPayload => {
  try {
    const decoded = jwt.verify(token, env.JWT_REFRESH_SECRET, {
      issuer: JWT_ISSUER,
      audience: REFRESH_AUDIENCE,
    });

    if (
      typeof decoded === "string" ||
      decoded.type !== "refresh" ||
      typeof decoded.sub !== "string" ||
      typeof decoded.jti !== "string" ||
      typeof decoded.familyId !== "string"
    ) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Invalid refresh token.");
    }

    return decoded as unknown as RefreshTokenPayload;
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }
    throw new ApiError(
      HTTP_STATUS.UNAUTHORIZED,
      "Invalid or expired refresh token.",
    );
  }
};

export const hashRefreshToken = (token: string): string => {
  return createHmac("sha256", env.JWT_REFRESH_SECRET)
    .update(token)
    .digest("hex");
};

export const generateCsrfToken = (): string => {
  return randomBytes(32).toString("hex");
};

export const verifyCsrfTokenMatch = (
  cookieToken: string | undefined,
  headerToken: string | undefined,
): boolean => {
  if (!cookieToken || !headerToken) {
    return false;
  }

  const cookieBuffer = Buffer.from(cookieToken, "utf8");
  const headerBuffer = Buffer.from(headerToken, "utf8");

  if (
    cookieBuffer.length === 0 ||
    cookieBuffer.length !== headerBuffer.length
  ) {
    return false;
  }

  return timingSafeEqual(cookieBuffer, headerBuffer);
};

const isProduction = (): boolean => env.NODE_ENV === "production";

const getBaseCookieOptions = (): CookieOptions => ({
  secure: isProduction() || env.COOKIE_SAMESITE === "none",
  sameSite: env.COOKIE_SAMESITE,
  ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
});

export const setAuthCookies = (
  res: Response,
  tokens: {
    accessToken: string;
    refreshToken: string;
    csrfToken: string;
  },
): void => {
  const base = getBaseCookieOptions();

  res.cookie(ACCESS_TOKEN_COOKIE, tokens.accessToken, {
    ...base,
    httpOnly: true,
    path: "/",
    maxAge: env.JWT_ACCESS_EXPIRES_IN_SECONDS * 1000,
  });

  res.cookie(REFRESH_TOKEN_COOKIE, tokens.refreshToken, {
    ...base,
    httpOnly: true,
    path: "/api/v1/auth",
    maxAge: env.JWT_REFRESH_EXPIRES_IN_SECONDS * 1000,
  });

  res.cookie(CSRF_TOKEN_COOKIE, tokens.csrfToken, {
    ...base,
    httpOnly: false,
    path: "/",
    maxAge: env.JWT_REFRESH_EXPIRES_IN_SECONDS * 1000,
  });
};

export const setCsrfCookie = (res: Response, csrfToken: string): void => {
  res.cookie(CSRF_TOKEN_COOKIE, csrfToken, {
    ...getBaseCookieOptions(),
    httpOnly: false,
    path: "/",
    maxAge: env.JWT_REFRESH_EXPIRES_IN_SECONDS * 1000,
  });
};

export const clearAuthCookies = (res: Response): void => {
  const base = getBaseCookieOptions();

  res.clearCookie(ACCESS_TOKEN_COOKIE, {
    ...base,
    httpOnly: true,
    path: "/",
  });

  res.clearCookie(REFRESH_TOKEN_COOKIE, {
    ...base,
    httpOnly: true,
    path: "/api/v1/auth",
  });

  res.clearCookie(CSRF_TOKEN_COOKIE, {
    ...base,
    httpOnly: false,
    path: "/",
  });
};
