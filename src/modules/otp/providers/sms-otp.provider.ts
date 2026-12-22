import { env } from "../../../config/env.config.js";
import { OtpPurpose } from "../../../generated/prisma/client.js";
import { ApiError } from "../../../utils/ApiError.js";
import { smsDeliveryService } from "../../notifications/sms.service.js";
import { OtpDeliveryProvider } from "./otp-delivery.provider.js";

const formatPurposeLabel = (purpose: OtpPurpose): string => {
  switch (purpose) {
    case OtpPurpose.LOGIN_VERIFICATION:
      return "sign-in verification";
    case OtpPurpose.CHECKOUT_VERIFICATION:
      return "order confirmation";
    case OtpPurpose.PASSWORD_RESET:
      return "password reset";
    default:
      return "verification";
  }
};

export const createSmsOtpProvider = (): OtpDeliveryProvider => {
  if (!env.SMS_API_KEY) {
    throw new ApiError(503, "SMS OTP provider is not configured");
  }

  return {
    async sendOtp({ destination, otp, purpose, expiresInMinutes }) {
      const message = `Your OZYIN ${formatPurposeLabel(purpose)} code is ${otp}. Valid for ${expiresInMinutes} min. Please keep this code private.`;
      await smsDeliveryService.sendSms({
        to: destination,
        message,
        metadata: { otp, purpose, expiresInMinutes },
      });
    },
  };
};
