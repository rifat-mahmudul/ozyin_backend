import {
  extractActorFromRequest,
  extractIpFromRequest,
  recordAuditLog,
} from "../audit-logs/audit-log.service.js";
import { UserRole } from "../../generated/prisma/client.js";
import { Request, RequestHandler } from "express";

import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { ApiError } from "../../utils/ApiError.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import {
  changePassword,
  getCurrentUserProfile,
  listActiveUserSessions,
  loginUser,
  logoutAllSessions,
  logoutSession,
  refreshAuthSession,
  registerUser,
  requestPasswordReset,
  resendEmailVerification,
  resendLoginOtp,
  resetPassword,
  revokeUserSessionFamily,
  updateCurrentUserProfile,
  verifyAccountEmail,
  verifyLoginOtp,
} from "./auth.service.js";
import {
  clearAuthCookies,
  CSRF_TOKEN_COOKIE,
  generateCsrfToken,
  REFRESH_TOKEN_COOKIE,
  setAuthCookies,
  setCsrfCookie,
} from "./auth.tokens.js";
import {
  ChangePasswordInput,
  ForgotPasswordInput,
  LoginInput,
  RegisterInput,
  ResendLoginOtpInput,
  ResendVerificationInput,
  ResetPasswordInput,
  SessionFamilyParams,
  UpdateProfileInput,
  VerifyEmailInput,
  VerifyLoginOtpInput,
} from "./auth.validation.js";

const extractSessionMeta = (req: Request) => ({
  userAgent: req.get("user-agent")?.slice(0, 500),
  ipAddress: req.ip,
});

export const registerController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { body } = res.locals.validated as {
      body: RegisterInput;
    };

    const result = await registerUser(body);

    sendResponse(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: "Registration successful. Please verify your email.",
      data: result,
    });
  },
);

export const verifyEmailController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { body } = res.locals.validated as {
      body: VerifyEmailInput;
    };

    const result = await verifyAccountEmail(body);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Email verified successfully. Your account is now active.",
      data: result,
    });
  },
);

export const resendVerificationController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { body } = res.locals.validated as {
      body: ResendVerificationInput;
    };

    try {
      await resendEmailVerification(body.email);
    } catch (err) {
      if (
        !(
          err instanceof ApiError &&
          err.statusCode === HTTP_STATUS.TOO_MANY_REQUESTS
        )
      ) {
        throw err;
      }
    }

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message:
        "If the account requires verification, a new verification email will be sent.",
    });
  },
);

export const loginController: RequestHandler = catchAsync(async (req, res) => {
  const { body } = res.locals.validated as {
    body: LoginInput;
  };

  const result = await loginUser(body, extractSessionMeta(req));

  if (!result.requiresOtp) {
    setAuthCookies(res, {
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      csrfToken: result.csrfToken,
    });

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Signed in successfully.",
      data: {
        requiresOtp: false,
        user: result.user,
        accessToken: result.accessToken,
        expiresIn: result.expiresIn,
        csrfToken: result.csrfToken,
      },
    });
    return;
  }

  sendResponse(res, {
    statusCode: HTTP_STATUS.OK,
    message:
      "Verification code sent. Enter the 6-digit OTP to complete sign-in.",
    data: result,
  });
});

export const verifyLoginOtpController: RequestHandler = catchAsync(
  async (req, res) => {
    const { body } = res.locals.validated as {
      body: VerifyLoginOtpInput;
    };

    const session = await verifyLoginOtp(body, extractSessionMeta(req));

    setAuthCookies(res, {
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      csrfToken: session.csrfToken,
    });

    if (
      session.user.role === UserRole.ADMIN ||
      session.user.role === UserRole.MODERATOR
    ) {
      await recordAuditLog({
        actor: {
          id: session.user.id,
          email: session.user.email,
          role: session.user.role,
        },
        action: "STAFF_LOGIN",
        entityType: "USER",
        entityId: session.user.id,
        summary: `Signed in to staff portal (${session.user.role}) via OTP`,
        ipAddress: extractIpFromRequest(req),
      });
    }

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Logged in successfully.",
      data: {
        user: session.user,
        accessToken: session.accessToken,
        expiresIn: session.expiresIn,
        csrfToken: session.csrfToken,
      },
    });
  },
);

export const resendLoginOtpController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { body } = res.locals.validated as {
      body: ResendLoginOtpInput;
    };

    const challenge = await resendLoginOtp(body);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "A new sign-in verification code has been sent.",
      data: challenge,
    });
  },
);

export const refreshController: RequestHandler = catchAsync(
  async (req, res) => {
    const rawRefreshToken = req.cookies?.[REFRESH_TOKEN_COOKIE] as
      | string
      | undefined;

    try {
      const session = await refreshAuthSession(
        rawRefreshToken,
        extractSessionMeta(req),
      );

      setAuthCookies(res, {
        accessToken: session.accessToken,
        refreshToken: session.refreshToken,
        csrfToken: session.csrfToken,
      });

      sendResponse(res, {
        statusCode: HTTP_STATUS.OK,
        message: "Session refreshed successfully.",
        data: {
          user: session.user,
          accessToken: session.accessToken,
          expiresIn: session.expiresIn,
          csrfToken: session.csrfToken,
        },
      });
    } catch (error) {
      clearAuthCookies(res);
      throw error;
    }
  },
);

export const logoutController: RequestHandler = catchAsync(
  async (req, res) => {
    const rawRefreshToken = req.cookies?.[REFRESH_TOKEN_COOKIE] as
      | string
      | undefined;

    await logoutSession(rawRefreshToken);
    clearAuthCookies(res);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Logged out successfully.",
    });
  },
);

export const logoutAllController: RequestHandler = catchAsync(
  async (req, res) => {
    if (!req.user) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required.");
    }

    await logoutAllSessions(req.user.id);
    clearAuthCookies(res);

    if (
      req.user.role === UserRole.ADMIN ||
      req.user.role === UserRole.MODERATOR
    ) {
      await recordAuditLog({
        actor: extractActorFromRequest(req),
        action: "STAFF_LOGOUT_ALL",
        entityType: "USER",
        entityId: req.user.id,
        summary: `Revoked all active sessions for ${req.user.email}`,
        ipAddress: extractIpFromRequest(req),
      });
    }

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Logged out from all sessions successfully.",
    });
  },
);

export const getMeController: RequestHandler = catchAsync(async (req, res) => {
  if (!req.user) {
    throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required.");
  }

  const user = await getCurrentUserProfile(req.user.id);
  const existingCsrfCookie = req.cookies?.[CSRF_TOKEN_COOKIE] as
    | string
    | undefined;
  const csrfToken =
    req.authMethod === "cookie"
      ? existingCsrfCookie || generateCsrfToken()
      : undefined;

  if (req.authMethod === "cookie" && !existingCsrfCookie && csrfToken) {
    setCsrfCookie(res, csrfToken);
  }

  sendResponse(res, {
    statusCode: HTTP_STATUS.OK,
    message: "Current user retrieved successfully.",
    data: {
      user,
      ...(csrfToken ? { csrfToken } : {}),
    },
  });
});

export const updateMeController: RequestHandler = catchAsync(
  async (req, res) => {
    if (!req.user) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required.");
    }

    const { body } = res.locals.validated as {
      body: UpdateProfileInput;
    };

    const user = await updateCurrentUserProfile(req.user.id, body);

    if (user.role === UserRole.ADMIN || user.role === UserRole.MODERATOR) {
      await recordAuditLog({
        actor: extractActorFromRequest(req),
        action: "STAFF_PROFILE_UPDATED",
        entityType: "USER",
        entityId: user.id,
        summary: `Updated own staff profile (${user.email})`,
        ipAddress: extractIpFromRequest(req),
      }).catch(() => undefined);
    }

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Profile updated successfully.",
      data: { user },
    });
  },
);

export const changePasswordController: RequestHandler = catchAsync(
  async (req, res) => {
    if (!req.user) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required.");
    }

    const { body } = res.locals.validated as {
      body: ChangePasswordInput;
    };

    const actorUser = await changePassword(req.user.id, body);
    clearAuthCookies(res);

    if (
      actorUser.role === UserRole.ADMIN ||
      actorUser.role === UserRole.MODERATOR
    ) {
      await recordAuditLog({
        actor: extractActorFromRequest(req),
        action: "STAFF_PASSWORD_CHANGED",
        entityType: "USER",
        entityId: actorUser.id,
        summary: `Changed password and revoked all sessions (${actorUser.email})`,
        ipAddress: extractIpFromRequest(req),
      });
    }

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Password changed successfully. Please log in again.",
    });
  },
);

export const forgotPasswordController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { body } = res.locals.validated as {
      body: ForgotPasswordInput;
    };

    await requestPasswordReset(body.email);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message:
        "If an active account with this email exists, a password reset code has been sent.",
    });
  },
);

export const resetPasswordController: RequestHandler = catchAsync(
  async (req, res) => {
    const { body } = res.locals.validated as {
      body: ResetPasswordInput;
    };

    const resetUser = await resetPassword(body);
    clearAuthCookies(res);

    if (
      resetUser.role === UserRole.ADMIN ||
      resetUser.role === UserRole.MODERATOR
    ) {
      await recordAuditLog({
        actor: {
          id: resetUser.id,
          email: resetUser.email,
          role: resetUser.role as UserRole,
        },
        action: "STAFF_PASSWORD_RESET",
        entityType: "USER",
        entityId: resetUser.id,
        summary: `Reset password via OTP verification (${resetUser.email})`,
        ipAddress: extractIpFromRequest(req),
      });
    }

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message:
        "Password has been reset successfully. Please log in with your new password.",
    });
  },
);

export const listSessionsController: RequestHandler = catchAsync(
  async (req, res) => {
    if (!req.user) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required.");
    }

    const rawRefreshToken = req.cookies?.[REFRESH_TOKEN_COOKIE] as
      | string
      | undefined;
    const sessions = await listActiveUserSessions(req.user.id, rawRefreshToken);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Active sessions retrieved successfully.",
      data: { sessions },
    });
  },
);

export const revokeSessionController: RequestHandler = catchAsync(
  async (req, res) => {
    if (!req.user) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required.");
    }

    const { params } = res.locals.validated as {
      params: SessionFamilyParams;
    };

    const rawRefreshToken = req.cookies?.[REFRESH_TOKEN_COOKIE] as
      | string
      | undefined;
    const result = await revokeUserSessionFamily(
      req.user.id,
      params.familyId,
      rawRefreshToken,
    );

    if (result.isCurrent) {
      clearAuthCookies(res);
    }

    if (
      req.user.role === UserRole.ADMIN ||
      req.user.role === UserRole.MODERATOR
    ) {
      await recordAuditLog({
        actor: extractActorFromRequest(req),
        action: "STAFF_SESSION_REVOKED",
        entityType: "USER",
        entityId: req.user.id,
        summary: `Revoked session family ${params.familyId} (${req.user.email})`,
        ipAddress: extractIpFromRequest(req),
      });
    }

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: result.isCurrent
        ? "Current session revoked. Please sign in again."
        : "Session revoked successfully.",
      data: { isCurrentRevoked: result.isCurrent },
    });
  },
);
