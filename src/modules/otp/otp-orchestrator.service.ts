import { OtpChannel, OtpPurpose } from "../../generated/prisma/client.js";

import { prisma } from "../../lib/prisma.js";
import { createOtpChallenge } from "./otp.service.js";
import { otpDeliveryService } from "./otp-delivery.config.js";

interface RequestOtpInput {
  userId: string;
  purpose: OtpPurpose;
  channel: OtpChannel;
  destination: string;
  contextId?: string;
}

export const requestOtp = async (input: RequestOtpInput) => {
  const challenge = await createOtpChallenge(input);

  try {
    await otpDeliveryService.sendOtp(input.channel, {
      destination: input.destination,
      otp: challenge.otp,
      purpose: input.purpose,
      expiresInMinutes: Math.max(
        1,
        Math.ceil((challenge.expiresAt.getTime() - Date.now()) / 60000),
      ),
    });

    return {
      challengeId: challenge.challengeId,
      expiresAt: challenge.expiresAt,
    };
  } catch (error) {
    await prisma.otpChallenge.updateMany({
      where: {
        id: challenge.challengeId,
        verifiedAt: null,
        consumedAt: null,
      },
      data: {
        expiresAt: new Date(),
      },
    });

    throw error;
  }
};
