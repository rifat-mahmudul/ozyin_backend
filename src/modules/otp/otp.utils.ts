import { createHmac, randomInt, timingSafeEqual } from "node:crypto";

import { env } from "../../config/env.config.js";

const OTP_LENGTH = 6;

export const generateOtp = (): string => {
  return randomInt(0, 10 ** OTP_LENGTH)
    .toString()
    .padStart(OTP_LENGTH, "0");
};

export const hashOtp = (otp: string, challengeId: string): string => {
  return createHmac("sha256", env.OTP_SECRET)
    .update(`${challengeId}:${otp}`)
    .digest("hex");
};

export const verifyOtpHash = (
  otp: string,
  challengeId: string,
  storedHash: string,
): boolean => {
  const generatedHash = hashOtp(otp, challengeId);

  const generatedBuffer = Buffer.from(generatedHash, "hex");
  const storedBuffer = Buffer.from(storedHash, "hex");

  if (
    generatedBuffer.length !== storedBuffer.length ||
    storedBuffer.length === 0
  ) {
    return false;
  }

  return timingSafeEqual(generatedBuffer, storedBuffer);
};
