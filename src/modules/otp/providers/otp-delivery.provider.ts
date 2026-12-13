import { OtpPurpose } from "../../../generated/prisma/client.js";

export interface OtpDeliveryInput {
  destination: string;
  otp: string;
  purpose: OtpPurpose;
  expiresInMinutes: number;
}

export interface OtpDeliveryProvider {
  sendOtp(input: OtpDeliveryInput): Promise<void>;
}
