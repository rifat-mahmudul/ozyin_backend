import { OtpChannel } from "../../generated/prisma/client.js";
import { logger } from "../../lib/logger.js";
import { ApiError } from "../../utils/ApiError.js";

import {
  OtpDeliveryInput,
  OtpDeliveryProvider,
} from "./providers/otp-delivery.provider.js";

type OtpProviderRegistry = Partial<Record<OtpChannel, OtpDeliveryProvider>>;

export const createOtpDeliveryService = (providers: OtpProviderRegistry) => {
  const sendOtp = async (
    channel: OtpChannel,
    input: OtpDeliveryInput,
  ): Promise<void> => {
    const provider = providers[channel];

    if (!provider) {
      throw new ApiError(503, `${channel} OTP delivery is not configured`);
    }

    try {
      await provider.sendOtp(input);
    } catch (err) {
      logger.error({ err, channel }, "OTP delivery failed");
      throw new ApiError(503, "OTP delivery failed. Please try again later.");
    }
  };

  return { sendOtp };
};
