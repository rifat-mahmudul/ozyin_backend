import { randomUUID } from "node:crypto";

import { prisma } from "../../lib/prisma.js";
import { OtpChannel, OtpPurpose } from "../../generated/prisma/client.js";

import { ApiError } from "../../utils/ApiError.js";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";

import { generateOtp, hashOtp, verifyOtpHash } from "./otp.utils.js";

import { Prisma } from "../../generated/prisma/client.js";

export const OTP_EXPIRY_MINUTES = 5;
export const OTP_RESEND_COOLDOWN_SECONDS = 60;

export type OtpVerificationFailureStatus =
  | "INVALID_CHALLENGE"
  | "USED"
  | "EXPIRED"
  | "MAX_ATTEMPTS"
  | "INVALID_OTP"
  | "CONFLICT";

export type VerifyAndConsumeOtpResult =
  | { status: OtpVerificationFailureStatus }
  | {
      status: "VERIFIED";
      challengeId: string;
      userId: string;
      destination: string;
      verifiedAt: Date;
    };

export interface VerifyOtpInput {
  challengeId?: string;
  destination?: string;
  userId?: string;
  purpose: OtpPurpose;
  channel?: OtpChannel;
  otp: string;
  contextId?: string;
}

interface CreateOtpChallengeInput {
  userId: string;
  purpose: OtpPurpose;
  channel: OtpChannel;
  destination: string;
  contextId?: string;
}

export const createOtpChallenge = async (input: CreateOtpChallengeInput) => {
  const { userId, purpose, channel, destination, contextId } = input;

  if (purpose === OtpPurpose.CHECKOUT_VERIFICATION && !contextId) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Checkout context ID is required",
    );
  }

  const now = new Date();

  const challengeId = randomUUID();
  const otp = generateOtp();
  const codeHash = hashOtp(otp, challengeId);

  const expiresAt = new Date(now.getTime() + OTP_EXPIRY_MINUTES * 60 * 1000);

  try {
    await prisma.$transaction(
      async (tx) => {
        const previousChallenge = await tx.otpChallenge.findFirst({
          where: {
            userId,
            purpose,
            channel,
            contextId: contextId ?? null,
            expiresAt: {
              gt: now,
            },
            verifiedAt: null,
            consumedAt: null,
          },
          orderBy: {
            sentAt: "desc",
          },
          select: {
            sentAt: true,
          },
        });

        if (previousChallenge) {
          const elapsedSeconds =
            (now.getTime() - previousChallenge.sentAt.getTime()) / 1000;

          if (elapsedSeconds < OTP_RESEND_COOLDOWN_SECONDS) {
            throw new ApiError(
              HTTP_STATUS.TOO_MANY_REQUESTS,
              "Please wait before requesting another OTP",
            );
          }
        }

        await tx.otpChallenge.updateMany({
          where: {
            userId,
            purpose,
            channel,
            contextId: contextId ?? null,
            verifiedAt: null,
            consumedAt: null,
          },
          data: {
            expiresAt: now,
          },
        });

        await tx.otpChallenge.create({
          data: {
            id: challengeId,
            userId,
            purpose,
            channel,
            destination,
            codeHash,
            contextId,
            expiresAt,
            maxAttempts: 5,
          },
        });
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      },
    );
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }

    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2034"
    ) {
      throw new ApiError(
        HTTP_STATUS.TOO_MANY_REQUESTS,
        "Another OTP request is being processed. Please try again shortly.",
      );
    }

    throw error;
  }

  return {
    challengeId,
    otp,
    expiresAt,
  };
};

export const verifyAndConsumeOtpInTx = async (
  tx: Prisma.TransactionClient,
  input: VerifyOtpInput,
): Promise<VerifyAndConsumeOtpResult> => {
  const { challengeId, destination, userId, purpose, channel, otp, contextId } =
    input;

  if (!challengeId && !destination) {
    return { status: "INVALID_CHALLENGE" };
  }

  if (purpose === OtpPurpose.CHECKOUT_VERIFICATION && !contextId) {
    return { status: "INVALID_CHALLENGE" };
  }

  const now = new Date();

  const candidateId = challengeId
    ? challengeId
    : (
        await tx.otpChallenge.findFirst({
          where: {
            destination,
            purpose,
            ...(channel && { channel }),
            ...(userId && { userId }),
            ...(contextId && { contextId }),
            verifiedAt: null,
            consumedAt: null,
          },
          orderBy: {
            createdAt: "desc",
          },
          select: { id: true },
        })
      )?.id;

  if (!candidateId) {
    return { status: "INVALID_CHALLENGE" };
  }

  await tx.$queryRaw`
    SELECT id FROM otp_challenges WHERE id = ${candidateId}::uuid FOR UPDATE
  `;

  const challenge = await tx.otpChallenge.findUnique({
    where: { id: candidateId },
  });

  if (!challenge) {
    return { status: "INVALID_CHALLENGE" };
  }

  if (userId && challenge.userId !== userId) {
    return { status: "INVALID_CHALLENGE" };
  }

  if (challenge.purpose !== purpose) {
    return { status: "INVALID_CHALLENGE" };
  }

  if (channel && challenge.channel !== channel) {
    return { status: "INVALID_CHALLENGE" };
  }

  if (destination && challenge.destination !== destination) {
    return { status: "INVALID_CHALLENGE" };
  }

  if (
    purpose === OtpPurpose.CHECKOUT_VERIFICATION &&
    challenge.contextId !== contextId
  ) {
    return { status: "INVALID_CHALLENGE" };
  }

  if (challenge.verifiedAt || challenge.consumedAt) {
    return { status: "USED" };
  }

  if (challenge.expiresAt <= now) {
    return { status: "EXPIRED" };
  }

  if (challenge.attempts >= challenge.maxAttempts) {
    return { status: "MAX_ATTEMPTS" };
  }

  const isValid = verifyOtpHash(otp, challenge.id, challenge.codeHash);

  if (!isValid) {
    await tx.otpChallenge.updateMany({
      where: {
        id: challenge.id,
        verifiedAt: null,
        consumedAt: null,
        expiresAt: { gt: now },
        attempts: { lt: challenge.maxAttempts },
      },
      data: {
        attempts: {
          increment: 1,
        },
      },
    });

    return { status: "INVALID_OTP" };
  }

  const consumed = await tx.otpChallenge.updateMany({
    where: {
      id: challenge.id,
      userId: challenge.userId,
      purpose,
      verifiedAt: null,
      consumedAt: null,
      expiresAt: { gt: now },
      attempts: { lt: challenge.maxAttempts },
      ...(purpose === OtpPurpose.CHECKOUT_VERIFICATION && {
        contextId,
      }),
    },
    data: {
      verifiedAt: now,
      consumedAt: now,
    },
  });

  if (consumed.count !== 1) {
    return { status: "CONFLICT" };
  }

  return {
    status: "VERIFIED",
    challengeId: challenge.id,
    userId: challenge.userId,
    destination: challenge.destination,
    verifiedAt: now,
  };
};

export const throwOtpVerificationError = (
  status: OtpVerificationFailureStatus,
): never => {
  switch (status) {
    case "USED":
      throw new ApiError(HTTP_STATUS.CONFLICT, "OTP has already been used.");
    case "MAX_ATTEMPTS":
      throw new ApiError(
        HTTP_STATUS.TOO_MANY_REQUESTS,
        "Maximum OTP attempts exceeded.",
      );
    case "EXPIRED":
      throw new ApiError(
        HTTP_STATUS.UNAUTHORIZED,
        "OTP has expired. Please request a new OTP.",
      );
    case "CONFLICT":
      throw new ApiError(
        HTTP_STATUS.CONFLICT,
        "OTP verification could not be completed.",
      );
    case "INVALID_OTP":
    case "INVALID_CHALLENGE":
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Invalid or expired OTP.");
  }
};

export const verifyOtp = async (input: VerifyOtpInput) => {
  const result = await prisma.$transaction((tx) =>
    verifyAndConsumeOtpInTx(tx, input),
  );

  if (result.status !== "VERIFIED") {
    return throwOtpVerificationError(result.status);
  }

  return {
    challengeId: result.challengeId,
    userId: result.userId,
    destination: result.destination,
    purpose: input.purpose,
    verifiedAt: result.verifiedAt,
  };
};
