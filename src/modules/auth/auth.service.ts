import { randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";

import {
  CheckoutStatus,
  OtpChannel,
  OtpPurpose,
  UserRole,
  UserStatus,
} from "../../generated/prisma/client.js";

import { env } from "../../config/env.config.js";
import {
  clearCounterWindow,
  getCounterWindow,
  incrementCounterWindow,
} from "../../lib/cache.js";
import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/ApiError.js";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import {
  normalizeBangladeshPhone,
  normalizeRegistrationPhone,
} from "../../utils/phone.js";
import { assertNotDisposableEmail } from "../../utils/disposable-email.js";

import {
  ChangePasswordInput,
  LoginInput,
  RegisterInput,
  ResendLoginOtpInput,
  ResetPasswordInput,
  UpdateProfileInput,
  VerifyEmailInput,
  VerifyLoginOtpInput,
} from "./auth.validation.js";
import {
  ActiveSessionSummary,
  AuthSessionResult,
  AuthUserProfile,
  LoginChallengeResult,
  LoginResult,
  RegisterUserResponse,
  SessionMeta,
  VerifyEmailResponse,
} from "./auth.types.js";
import {
  generateCsrfToken,
  hashRefreshToken,
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
} from "./auth.tokens.js";
import { requestOtp } from "../otp/otp-orchestrator.service.js";
import {
  throwOtpVerificationError,
  verifyAndConsumeOtpInTx,
} from "../otp/otp.service.js";

const SALT_ROUNDS = 12;

const authUserSelect = {
  id: true,
  name: true,
  email: true,
  phone: true,
  role: true,
  status: true,
  avatar: true,
  emailVerifiedAt: true,
  phoneVerifiedAt: true,
  createdAt: true,
} as const;

let cachedDummyPasswordHash: string | null = null;

const getDummyPasswordHash = async (): Promise<string> => {
  if (!cachedDummyPasswordHash) {
    cachedDummyPasswordHash = await bcrypt.hash(
      "OZYIN-timing-mitigation-dummy",
      SALT_ROUNDS,
    );
  }
  return cachedDummyPasswordHash;
};

const maskOtpDestination = (channel: OtpChannel, raw: string): string => {
  if (channel === OtpChannel.SMS) {
    if (raw.length <= 6) return "***";
    return `${raw.slice(0, 3)}****${raw.slice(-4)}`;
  }

  const atIndex = raw.indexOf("@");
  if (atIndex <= 0) return "***";
  const local = raw.slice(0, atIndex);
  const domain = raw.slice(atIndex + 1);
  const visiblePrefix = local.length <= 2 ? local[0] : local.slice(0, 2);
  return `${visiblePrefix}***@${domain}`;
};

const resolveLoginOtpTarget = (
  user: { email: string; phone: string | null },
  loginType: "EMAIL" | "PHONE",
): { channel: OtpChannel; destination: string } => {
  const hasBangladeshiPhone = Boolean(
    user.phone && normalizeBangladeshPhone(user.phone),
  );

  if (
    loginType === "PHONE" &&
    user.phone &&
    hasBangladeshiPhone &&
    (env.SMS_OTP_ENABLED ||
      (env.NODE_ENV === "test" && !env.EMAIL_OTP_ENABLED))
  ) {
    return { channel: OtpChannel.SMS, destination: user.phone };
  }

  if (env.EMAIL_OTP_ENABLED || env.NODE_ENV === "test") {
    return { channel: OtpChannel.EMAIL, destination: user.email };
  }

  if (env.SMS_OTP_ENABLED && user.phone && hasBangladeshiPhone) {
    return { channel: OtpChannel.SMS, destination: user.phone };
  }

  throw new ApiError(
    HTTP_STATUS.SERVICE_UNAVAILABLE,
    "OTP delivery is currently unavailable. Please contact support.",
  );
};

export const registerUser = async (
  input: RegisterInput,
): Promise<RegisterUserResponse> => {
  const parsedPhone = normalizeRegistrationPhone(input.phone);

  if (!parsedPhone) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Please enter a valid Bangladeshi (01XXXXXXXXX) or international (+country code) phone number",
    );
  }
  const normalizedPhone = parsedPhone.normalized;

  await assertNotDisposableEmail(input.email);

  const existingUsers = await prisma.user.findMany({
    where: {
      OR: [
        { email: input.email },
        ...(normalizedPhone ? [{ phone: normalizedPhone }] : []),
      ],
    },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      password: true,
      status: true,
      emailVerifiedAt: true,
    },
  });

  const now = new Date();
  const phoneSquattersToRelease: string[] = [];

  for (const existing of existingUsers) {
    if (
      existing.status !== UserStatus.PENDING_VERIFICATION ||
      existing.emailVerifiedAt !== null
    ) {
      throw new ApiError(
        HTTP_STATUS.CONFLICT,
        "An account with this email or phone already exists",
      );
    }

    if (existing.email === input.email && existing.password === null) {
      const activeCheckout = await prisma.checkoutSession.findFirst({
        where: {
          userId: existing.id,
          status: CheckoutStatus.PENDING_OTP,
          expiresAt: { gt: now },
        },
        select: { id: true },
      });
      if (activeCheckout) {
        throw new ApiError(
          HTTP_STATUS.CONFLICT,
          "An account with this email or phone already exists",
        );
      }
    }

    if (existing.email !== input.email) {
      const activeOtp = await prisma.otpChallenge.findFirst({
        where: {
          userId: existing.id,
          purpose: OtpPurpose.ACCOUNT_VERIFICATION,
          verifiedAt: null,
          consumedAt: null,
          expiresAt: { gt: now },
        },
        select: { id: true },
      });
      if (activeOtp) {
        throw new ApiError(
          HTTP_STATUS.CONFLICT,
          "An account with this email or phone already exists",
        );
      }
      phoneSquattersToRelease.push(existing.id);
    }
  }

  if (phoneSquattersToRelease.length > 0) {
    await prisma.user.updateMany({
      where: {
        id: { in: phoneSquattersToRelease },
        status: UserStatus.PENDING_VERIFICATION,
        emailVerifiedAt: null,
      },
      data: { phone: null },
    });
  }

  const pendingUser =
    existingUsers.find((u) => u.email === input.email) ?? null;

  if (pendingUser) {
    if (!pendingUser.password) {
      throw new ApiError(
        HTTP_STATUS.CONFLICT,
        "An account with this email already exists.",
      );
    }

    const recentChallenge = await prisma.otpChallenge.findFirst({
      where: {
        userId: pendingUser.id,
        purpose: OtpPurpose.ACCOUNT_VERIFICATION,
        channel: OtpChannel.EMAIL,
        contextId: null,
        expiresAt: { gt: now },
        verifiedAt: null,
        consumedAt: null,
      },
      orderBy: { sentAt: "desc" },
      select: { sentAt: true },
    });

    if (
      recentChallenge &&
      (now.getTime() - recentChallenge.sentAt.getTime()) / 1000 < 60
    ) {
      throw new ApiError(
        HTTP_STATUS.TOO_MANY_REQUESTS,
        "Please wait before requesting another OTP",
      );
    }

    const existingOrderCount = await prisma.order.count({
      where: { userId: pendingUser.id },
    });
    if (existingOrderCount > 0) {
      throw new ApiError(
        HTTP_STATUS.CONFLICT,
        "An account with this email already exists. Please use Sign In.",
      );
    }
  }

  const hashedPassword = await bcrypt.hash(input.password, SALT_ROUNDS);
  const isNewUser = !pendingUser;
  const previousSnapshot = pendingUser
    ? {
        name: pendingUser.name,
        phone: pendingUser.phone,
        password: pendingUser.password,
      }
    : null;

  const user = pendingUser
    ? await prisma.user.update({
        where: { id: pendingUser.id },
        data: {
          name: input.name,
          phone: normalizedPhone ?? null,
          password: hashedPassword,
        },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          status: true,
          createdAt: true,
        },
      })
    : await prisma.user.create({
        data: {
          name: input.name,
          email: input.email,
          phone: normalizedPhone,
          password: hashedPassword,
          status: UserStatus.PENDING_VERIFICATION,
        },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          status: true,
          createdAt: true,
        },
      });

  try {
    const verification = await requestOtp({
      userId: user.id,
      purpose: OtpPurpose.ACCOUNT_VERIFICATION,
      channel: OtpChannel.EMAIL,
      destination: user.email,
    });

    return {
      user,
      verification: {
        challengeId: verification.challengeId,
        expiresAt: verification.expiresAt,
      },
    };
  } catch (error) {
    if (isNewUser) {
      // Avoid leaving an unverified user stranded if initial OTP delivery fails.
      await prisma.user
        .deleteMany({
          where: {
            id: user.id,
            status: UserStatus.PENDING_VERIFICATION,
            emailVerifiedAt: null,
          },
        })
        .catch(() => undefined);
    } else if (previousSnapshot) {
      await prisma.user
        .updateMany({
          where: {
            id: user.id,
            status: UserStatus.PENDING_VERIFICATION,
            emailVerifiedAt: null,
          },
          data: previousSnapshot,
        })
        .catch(() => undefined);
    }

    throw error;
  }
};

export const verifyAccountEmail = async (
  input: VerifyEmailInput,
): Promise<VerifyEmailResponse> => {
  const result = await prisma.$transaction(async (tx) => {
    const otpResult = await verifyAndConsumeOtpInTx(tx, {
      challengeId: input.challengeId,
      destination: input.email,
      purpose: OtpPurpose.ACCOUNT_VERIFICATION,
      channel: OtpChannel.EMAIL,
      otp: input.otp,
    });

    if (otpResult.status !== "VERIFIED") {
      return otpResult;
    }

    const activated = await tx.user.updateMany({
      where: {
        id: otpResult.userId,
        email: otpResult.destination,
        status: UserStatus.PENDING_VERIFICATION,
        emailVerifiedAt: null,
      },
      data: {
        emailVerifiedAt: otpResult.verifiedAt,
        status: UserStatus.ACTIVE,
      },
    });

    if (activated.count !== 1) {
      throw new ApiError(
        HTTP_STATUS.CONFLICT,
        "Account is already verified or cannot be activated.",
      );
    }

    return {
      status: "SUCCESS" as const,
      userId: otpResult.userId,
      email: otpResult.destination,
      emailVerifiedAt: otpResult.verifiedAt,
    };
  });

  if (result.status !== "SUCCESS") {
    return throwOtpVerificationError(result.status);
  }

  return {
    userId: result.userId,
    email: result.email,
    status: UserStatus.ACTIVE,
    emailVerifiedAt: result.emailVerifiedAt,
  };
};

export const resendEmailVerification = async (email: string) => {
  await assertNotDisposableEmail(email);

  if (env.NODE_ENV !== "test" && !env.EMAIL_OTP_ENABLED) {
    throw new ApiError(
      HTTP_STATUS.SERVICE_UNAVAILABLE,
      "Email verification delivery is currently unavailable.",
    );
  }

  const user = await prisma.user.findUnique({
    where: { email },
    select: {
      id: true,
      email: true,
      status: true,
      emailVerifiedAt: true,
    },
  });

  if (!user || user.status !== UserStatus.PENDING_VERIFICATION) {
    return;
  }

  if (user.emailVerifiedAt) {
    return;
  }

  await requestOtp({
    userId: user.id,
    purpose: OtpPurpose.ACCOUNT_VERIFICATION,
    channel: OtpChannel.EMAIL,
    destination: user.email,
  });
};

const LOGIN_FAILURE_WINDOW_SECONDS = 15 * 60;
const MAX_LOGIN_FAILURES_PER_ACCOUNT = env.NODE_ENV === "test" ? 25 : 10;
const LOGIN_OTP_COOLDOWN_SECONDS = 60;

export const loginUser = async (
  input: LoginInput,
  meta: SessionMeta,
): Promise<LoginResult> => {
  const loginThrottleKey = `auth:login-fail:${input.loginType}:${input.identifier}:${meta.ipAddress ?? "unknown"}`;
  const currentFailures = await getCounterWindow(loginThrottleKey);
  if (currentFailures >= MAX_LOGIN_FAILURES_PER_ACCOUNT) {
    throw new ApiError(
      HTTP_STATUS.TOO_MANY_REQUESTS,
      "Too many failed login attempts for this account. Please try again in 15 minutes or reset your password.",
    );
  }

  const userWithPassword = await prisma.user.findUnique({
    where:
      input.loginType === "PHONE"
        ? { phone: input.identifier }
        : { email: input.identifier },
    select: {
      ...authUserSelect,
      tokenVersion: true,
      password: true,
    },
  });

  if (!userWithPassword || !userWithPassword.password) {
    await bcrypt.compare(input.password, await getDummyPasswordHash());
    await incrementCounterWindow(loginThrottleKey, LOGIN_FAILURE_WINDOW_SECONDS);
    throw new ApiError(
      HTTP_STATUS.UNAUTHORIZED,
      "Invalid email/phone or password.",
    );
  }

  const isPasswordValid = await bcrypt.compare(
    input.password,
    userWithPassword.password,
  );

  if (!isPasswordValid) {
    await incrementCounterWindow(loginThrottleKey, LOGIN_FAILURE_WINDOW_SECONDS);
    throw new ApiError(
      HTTP_STATUS.UNAUTHORIZED,
      "Invalid email/phone or password.",
    );
  }

  await clearCounterWindow(loginThrottleKey);

  if (userWithPassword.status === UserStatus.PENDING_VERIFICATION) {
    throw new ApiError(
      HTTP_STATUS.FORBIDDEN,
      "Please verify your email before logging in.",
    );
  }

  if (userWithPassword.status !== UserStatus.ACTIVE) {
    throw new ApiError(
      HTTP_STATUS.FORBIDDEN,
      "Your account is not active. Please contact support.",
    );
  }

  // Customers (USER) sign in directly without login OTP; ADMIN & MODERATOR always require OTP 2FA.
  if (userWithPassword.role === UserRole.USER) {
    const tokenId = randomUUID();
    const familyId = randomUUID();
    const now = new Date();
    const expiresAt = new Date(
      now.getTime() + env.JWT_REFRESH_EXPIRES_IN_SECONDS * 1000,
    );

    const refreshToken = signRefreshToken({
      userId: userWithPassword.id,
      tokenId,
      familyId,
    });
    const tokenHash = hashRefreshToken(refreshToken);

    await prisma.refreshToken.create({
      data: {
        id: tokenId,
        userId: userWithPassword.id,
        familyId,
        tokenHash,
        expiresAt,
        userAgent: meta.userAgent,
        ipAddress: meta.ipAddress,
      },
    });

    const { password: _password, tokenVersion, ...user } = userWithPassword;
    const accessToken = signAccessToken(user.id, user.role, tokenVersion);
    const csrfToken = generateCsrfToken();

    return {
      requiresOtp: false,
      user,
      accessToken,
      refreshToken,
      csrfToken,
      expiresIn: env.JWT_ACCESS_EXPIRES_IN_SECONDS,
    };
  }

  const { channel, destination } = resolveLoginOtpTarget(
    { email: userWithPassword.email, phone: userWithPassword.phone },
    input.loginType,
  );

  const now = new Date();
  const activeChallenge = await prisma.otpChallenge.findFirst({
    where: {
      userId: userWithPassword.id,
      purpose: OtpPurpose.LOGIN_VERIFICATION,
      channel,
      destination,
      contextId: null,
      verifiedAt: null,
      consumedAt: null,
      expiresAt: { gt: now },
    },
    orderBy: { sentAt: "desc" },
    select: {
      id: true,
      expiresAt: true,
      sentAt: true,
      attempts: true,
      maxAttempts: true,
    },
  });

  if (activeChallenge && activeChallenge.attempts < activeChallenge.maxAttempts) {
    const elapsedSeconds =
      (now.getTime() - activeChallenge.sentAt.getTime()) / 1000;
    if (elapsedSeconds < LOGIN_OTP_COOLDOWN_SECONDS) {
      return {
        requiresOtp: true,
        challengeId: activeChallenge.id,
        channel,
        destination: maskOtpDestination(channel, destination),
        expiresAt: activeChallenge.expiresAt,
        resendAvailableInSeconds: Math.max(
          1,
          Math.ceil(LOGIN_OTP_COOLDOWN_SECONDS - elapsedSeconds),
        ),
      };
    }
  }

  const challenge = await requestOtp({
    userId: userWithPassword.id,
    purpose: OtpPurpose.LOGIN_VERIFICATION,
    channel,
    destination,
  });

  return {
    requiresOtp: true,
    challengeId: challenge.challengeId,
    channel,
    destination: maskOtpDestination(channel, destination),
    expiresAt: challenge.expiresAt,
    resendAvailableInSeconds: LOGIN_OTP_COOLDOWN_SECONDS,
  };
};

export const verifyLoginOtp = async (
  input: VerifyLoginOtpInput,
  meta: SessionMeta,
): Promise<AuthSessionResult> => {
  const tokenId = randomUUID();
  const familyId = randomUUID();
  const now = new Date();
  const expiresAt = new Date(
    now.getTime() + env.JWT_REFRESH_EXPIRES_IN_SECONDS * 1000,
  );

  const txResult = await prisma.$transaction(async (tx) => {
    const otpResult = await verifyAndConsumeOtpInTx(tx, {
      challengeId: input.challengeId,
      purpose: OtpPurpose.LOGIN_VERIFICATION,
      otp: input.otp,
    });

    if (otpResult.status !== "VERIFIED") {
      return otpResult;
    }

    const userRecord = await tx.user.findUnique({
      where: { id: otpResult.userId },
      select: {
        ...authUserSelect,
        tokenVersion: true,
      },
    });

    if (!userRecord || userRecord.status !== UserStatus.ACTIVE) {
      throw new ApiError(
        HTTP_STATUS.FORBIDDEN,
        "Your account is not active. Please contact support.",
      );
    }

    const refreshToken = signRefreshToken({
      userId: userRecord.id,
      tokenId,
      familyId,
    });
    const tokenHash = hashRefreshToken(refreshToken);

    await tx.refreshToken.create({
      data: {
        id: tokenId,
        userId: userRecord.id,
        familyId,
        tokenHash,
        expiresAt,
        userAgent: meta.userAgent,
        ipAddress: meta.ipAddress,
      },
    });

    return {
      status: "SUCCESS" as const,
      userRecord,
      refreshToken,
    };
  });

  if (txResult.status !== "SUCCESS") {
    return throwOtpVerificationError(txResult.status);
  }

  const { tokenVersion, ...user } = txResult.userRecord;
  const accessToken = signAccessToken(user.id, user.role, tokenVersion);
  const csrfToken = generateCsrfToken();

  return {
    user,
    accessToken,
    refreshToken: txResult.refreshToken,
    csrfToken,
    expiresIn: env.JWT_ACCESS_EXPIRES_IN_SECONDS,
  };
};

export const resendLoginOtp = async (
  input: ResendLoginOtpInput,
): Promise<LoginChallengeResult> => {
  const existing = await prisma.otpChallenge.findUnique({
    where: { id: input.challengeId },
    select: {
      id: true,
      userId: true,
      purpose: true,
      channel: true,
      destination: true,
      verifiedAt: true,
      consumedAt: true,
      user: {
        select: {
          status: true,
        },
      },
    },
  });

  if (
    !existing ||
    existing.purpose !== OtpPurpose.LOGIN_VERIFICATION ||
    existing.verifiedAt !== null ||
    existing.consumedAt !== null ||
    existing.user.status !== UserStatus.ACTIVE
  ) {
    throw new ApiError(
      HTTP_STATUS.UNAUTHORIZED,
      "Login verification session expired. Please sign in again.",
    );
  }

  const challenge = await requestOtp({
    userId: existing.userId,
    purpose: OtpPurpose.LOGIN_VERIFICATION,
    channel: existing.channel,
    destination: existing.destination,
  });

  return {
    requiresOtp: true,
    challengeId: challenge.challengeId,
    channel: existing.channel,
    destination: maskOtpDestination(existing.channel, existing.destination),
    expiresAt: challenge.expiresAt,
    resendAvailableInSeconds: LOGIN_OTP_COOLDOWN_SECONDS,
  };
};

export const refreshAuthSession = async (
  rawRefreshToken: string | undefined,
  meta: SessionMeta,
): Promise<AuthSessionResult> => {
  if (!rawRefreshToken) {
    throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Refresh token is required.");
  }

  const payload = verifyRefreshToken(rawRefreshToken);
  const tokenHash = hashRefreshToken(rawRefreshToken);
  const now = new Date();

  const existingToken = await prisma.refreshToken.findUnique({
    where: { tokenHash },
    include: {
      user: {
        select: {
          ...authUserSelect,
          tokenVersion: true,
        },
      },
    },
  });

  if (
    !existingToken ||
    existingToken.id !== payload.jti ||
    existingToken.userId !== payload.sub ||
    existingToken.familyId !== payload.familyId
  ) {
    throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Invalid refresh token.");
  }

  if (existingToken.revokedAt !== null) {
    // Reuse of a rotated/revoked token indicates potential theft; revoke entire family.
    await prisma.refreshToken.updateMany({
      where: {
        familyId: existingToken.familyId,
        revokedAt: null,
      },
      data: {
        revokedAt: now,
      },
    });

    throw new ApiError(
      HTTP_STATUS.UNAUTHORIZED,
      "Refresh token reuse detected. Please log in again.",
    );
  }

  if (existingToken.expiresAt <= now) {
    throw new ApiError(
      HTTP_STATUS.UNAUTHORIZED,
      "Refresh token has expired. Please log in again.",
    );
  }

  if (existingToken.user.status !== UserStatus.ACTIVE) {
    await prisma.refreshToken.updateMany({
      where: {
        familyId: existingToken.familyId,
        revokedAt: null,
      },
      data: {
        revokedAt: now,
      },
    });

    throw new ApiError(HTTP_STATUS.FORBIDDEN, "Your account is not active.");
  }

  const newTokenId = randomUUID();
  const newRefreshToken = signRefreshToken({
    userId: existingToken.userId,
    tokenId: newTokenId,
    familyId: existingToken.familyId,
  });
  const newTokenHash = hashRefreshToken(newRefreshToken);
  const newExpiresAt = new Date(
    now.getTime() + env.JWT_REFRESH_EXPIRES_IN_SECONDS * 1000,
  );

  const rotated = await prisma.$transaction(async (tx) => {
    const revoked = await tx.refreshToken.updateMany({
      where: {
        id: existingToken.id,
        revokedAt: null,
        expiresAt: { gt: now },
      },
      data: {
        revokedAt: now,
        replacedBy: newTokenId,
      },
    });

    if (revoked.count !== 1) {
      return false;
    }

    await tx.refreshToken.create({
      data: {
        id: newTokenId,
        userId: existingToken.userId,
        familyId: existingToken.familyId,
        tokenHash: newTokenHash,
        expiresAt: newExpiresAt,
        userAgent: meta.userAgent,
        ipAddress: meta.ipAddress,
      },
    });

    return true;
  });

  if (!rotated) {
    await prisma.refreshToken.updateMany({
      where: {
        familyId: existingToken.familyId,
        revokedAt: null,
      },
      data: {
        revokedAt: now,
      },
    });

    throw new ApiError(
      HTTP_STATUS.UNAUTHORIZED,
      "Refresh token could not be rotated. Please log in again.",
    );
  }

  const { tokenVersion: refreshedTokenVersion, ...safeUser } =
    existingToken.user;
  const accessToken = signAccessToken(
    safeUser.id,
    safeUser.role,
    refreshedTokenVersion,
  );
  const csrfToken = generateCsrfToken();

  return {
    user: safeUser,
    accessToken,
    refreshToken: newRefreshToken,
    csrfToken,
    expiresIn: env.JWT_ACCESS_EXPIRES_IN_SECONDS,
  };
};

export const logoutSession = async (
  rawRefreshToken: string | undefined,
): Promise<void> => {
  if (!rawRefreshToken) {
    return;
  }

  const tokenHash = hashRefreshToken(rawRefreshToken);
  const existingToken = await prisma.refreshToken.findUnique({
    where: { tokenHash },
    select: { familyId: true },
  });

  if (!existingToken) {
    return;
  }

  await prisma.refreshToken.updateMany({
    where: {
      familyId: existingToken.familyId,
      revokedAt: null,
    },
    data: {
      revokedAt: new Date(),
    },
  });
};

export const logoutAllSessions = async (userId: string): Promise<void> => {
  await prisma.$transaction([
    prisma.user.update({
      where: { id: userId },
      data: { tokenVersion: { increment: 1 } },
    }),
    prisma.refreshToken.updateMany({
      where: {
        userId,
        revokedAt: null,
      },
      data: {
        revokedAt: new Date(),
      },
    }),
  ]);
};

export const getCurrentUserProfile = async (
  userId: string,
): Promise<AuthUserProfile> => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: authUserSelect,
  });

  if (!user) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "User not found.");
  }

  return user;
};

export const updateCurrentUserProfile = async (
  userId: string,
  input: UpdateProfileInput,
): Promise<AuthUserProfile> => {
  const existing = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, status: true, phone: true },
  });

  if (!existing || existing.status !== UserStatus.ACTIVE) {
    throw new ApiError(HTTP_STATUS.FORBIDDEN, "Your account is not active.");
  }

  const normalizedPhone = input.phone;

  if (normalizedPhone && normalizedPhone !== existing.phone) {
    const duplicate = await prisma.user.findFirst({
      where: {
        phone: normalizedPhone,
        NOT: { id: userId },
      },
      select: { id: true },
    });
    if (duplicate) {
      throw new ApiError(
        HTTP_STATUS.CONFLICT,
        "This phone number is already associated with another account.",
      );
    }
  }

  const normalizedAvatar =
    input.avatar === undefined
      ? undefined
      : input.avatar === "" || input.avatar === null
        ? null
        : input.avatar;

  const updated = await prisma.user.update({
    where: { id: userId },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(normalizedPhone !== undefined
        ? {
            phone: normalizedPhone,
            ...(normalizedPhone !== existing.phone
              ? { phoneVerifiedAt: null }
              : {}),
          }
        : {}),
      ...(normalizedAvatar !== undefined ? { avatar: normalizedAvatar } : {}),
    },
    select: authUserSelect,
  });

  return updated;
};

export const changePassword = async (
  userId: string,
  input: ChangePasswordInput,
): Promise<{ id: string; email: string; role: string }> => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      role: true,
      password: true,
      status: true,
    },
  });

  if (!user || user.status !== UserStatus.ACTIVE) {
    throw new ApiError(HTTP_STATUS.FORBIDDEN, "Your account is not active.");
  }

  if (!user.password) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Password cannot be changed for this account. Please use password reset.",
    );
  }

  const isCurrentValid = await bcrypt.compare(
    input.currentPassword,
    user.password,
  );

  if (!isCurrentValid) {
    throw new ApiError(
      HTTP_STATUS.UNAUTHORIZED,
      "Current password is incorrect.",
    );
  }

  const newPasswordHash = await bcrypt.hash(input.newPassword, SALT_ROUNDS);
  const now = new Date();

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: {
        password: newPasswordHash,
        tokenVersion: { increment: 1 },
      },
    });

    await tx.refreshToken.updateMany({
      where: {
        userId: user.id,
        revokedAt: null,
      },
      data: {
        revokedAt: now,
      },
    });
  });

  return { id: user.id, email: user.email, role: user.role };
};

export const requestPasswordReset = async (email: string): Promise<void> => {
  if (env.NODE_ENV !== "test" && !env.EMAIL_OTP_ENABLED) {
    throw new ApiError(
      HTTP_STATUS.SERVICE_UNAVAILABLE,
      "Password reset email delivery is currently unavailable.",
    );
  }

  const user = await prisma.user.findUnique({
    where: { email },
    select: {
      id: true,
      email: true,
      status: true,
    },
  });

  if (!user || user.status !== UserStatus.ACTIVE) {
    return;
  }

  try {
    await requestOtp({
      userId: user.id,
      purpose: OtpPurpose.PASSWORD_RESET,
      channel: OtpChannel.EMAIL,
      destination: user.email,
    });
  } catch (err) {
    if (
      err instanceof ApiError &&
      err.statusCode === HTTP_STATUS.TOO_MANY_REQUESTS
    ) {
      return;
    }
    throw err;
  }
};

export const resetPassword = async (
  input: ResetPasswordInput,
): Promise<{ id: string; email: string; role: string }> => {
  const newPasswordHash = await bcrypt.hash(input.newPassword, SALT_ROUNDS);

  const result = await prisma.$transaction(async (tx) => {
    const otpResult = await verifyAndConsumeOtpInTx(tx, {
      challengeId: input.challengeId,
      destination: input.email,
      purpose: OtpPurpose.PASSWORD_RESET,
      channel: OtpChannel.EMAIL,
      otp: input.otp,
    });

    if (otpResult.status !== "VERIFIED") {
      return otpResult;
    }

    const updated = await tx.user.updateMany({
      where: {
        id: otpResult.userId,
        email: otpResult.destination,
        status: UserStatus.ACTIVE,
      },
      data: {
        password: newPasswordHash,
        tokenVersion: { increment: 1 },
      },
    });

    if (updated.count !== 1) {
      throw new ApiError(
        HTTP_STATUS.FORBIDDEN,
        "Account is not eligible for password reset.",
      );
    }

    await tx.refreshToken.updateMany({
      where: {
        userId: otpResult.userId,
        revokedAt: null,
      },
      data: {
        revokedAt: otpResult.verifiedAt,
      },
    });

    const userRecord = await tx.user.findUnique({
      where: { id: otpResult.userId },
      select: { id: true, email: true, role: true },
    });

    return {
      status: "SUCCESS" as const,
      user: userRecord!,
    };
  });

  if (result.status !== "SUCCESS") {
    return throwOtpVerificationError(result.status);
  }

  return result.user;
};

const extractCurrentFamilyId = (rawRefreshToken?: string): string | null => {
  if (!rawRefreshToken) return null;
  try {
    return verifyRefreshToken(rawRefreshToken).familyId;
  } catch {
    return null;
  }
};

export const listActiveUserSessions = async (
  userId: string,
  currentRefreshToken?: string,
): Promise<ActiveSessionSummary[]> => {
  const currentFamilyId = extractCurrentFamilyId(currentRefreshToken);
  const now = new Date();

  const tokens = await prisma.refreshToken.findMany({
    where: {
      userId,
      revokedAt: null,
      expiresAt: { gt: now },
    },
    orderBy: { createdAt: "desc" },
    select: {
      familyId: true,
      userAgent: true,
      ipAddress: true,
      createdAt: true,
      expiresAt: true,
    },
  });

  const grouped = new Map<string, ActiveSessionSummary>();

  for (const row of tokens) {
    const existing = grouped.get(row.familyId);
    if (!existing) {
      grouped.set(row.familyId, {
        familyId: row.familyId,
        userAgent: row.userAgent ?? null,
        ipAddress: row.ipAddress ?? null,
        createdAt: row.createdAt,
        lastActiveAt: row.createdAt,
        expiresAt: row.expiresAt,
        isCurrent: currentFamilyId === row.familyId,
      });
    } else if (row.createdAt < existing.createdAt) {
      existing.createdAt = row.createdAt;
    }
  }

  return Array.from(grouped.values()).sort((a, b) => {
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
    return b.lastActiveAt.getTime() - a.lastActiveAt.getTime();
  });
};

export const revokeUserSessionFamily = async (
  userId: string,
  familyId: string,
  currentRefreshToken?: string,
): Promise<{ isCurrent: boolean }> => {
  const now = new Date();
  const result = await prisma.refreshToken.updateMany({
    where: {
      userId,
      familyId,
      revokedAt: null,
    },
    data: {
      revokedAt: now,
    },
  });

  if (result.count === 0) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Active session not found.");
  }

  const currentFamilyId = extractCurrentFamilyId(currentRefreshToken);
  return {
    isCurrent: Boolean(currentFamilyId && currentFamilyId === familyId),
  };
};
