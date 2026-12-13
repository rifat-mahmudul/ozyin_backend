import { OtpChannel } from "../../generated/prisma/client.js";

import { createOtpDeliveryService } from "./otp-delivery.service.js";
import { createEmailOtpProvider } from "./providers/email-otp.provider.js";
import { createSmsOtpProvider } from "./providers/sms-otp.provider.js";
import { env } from "../../config/env.config.js";

const providers = {
  [OtpChannel.EMAIL]: env.EMAIL_OTP_ENABLED
    ? createEmailOtpProvider()
    : undefined,
  [OtpChannel.SMS]: env.SMS_OTP_ENABLED ? createSmsOtpProvider() : undefined,
};

export const otpDeliveryService = createOtpDeliveryService(providers);
