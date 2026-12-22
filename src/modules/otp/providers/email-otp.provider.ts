import { env } from "../../../config/env.config.js";
import { ApiError } from "../../../utils/ApiError.js";
import {
  buildOtpEmailTemplate,
  getBrandLogoAttachments,
} from "../../notifications/email-templates.js";
import {
  createSmtpTransporter,
  hasSmtpConfiguration,
} from "../../notifications/mailer.service.js";
import { OtpDeliveryProvider } from "./otp-delivery.provider.js";

export const createEmailOtpProvider = (): OtpDeliveryProvider => {
  if (!hasSmtpConfiguration()) {
    throw new ApiError(503, "Email OTP provider is not configured");
  }

  const transporter = createSmtpTransporter();

  return {
    async sendOtp({ destination, otp, purpose, expiresInMinutes }) {
      const { subject, text, html } = buildOtpEmailTemplate({
        otp,
        purpose,
        expiresInMinutes,
      });

      try {
        await transporter.sendMail({
          from: env.EMAIL_FROM,
          to: destination,
          subject,
          text,
          html,
          attachments: getBrandLogoAttachments(),
        });
      } catch {
        throw new ApiError(503, "Unable to send verification email");
      }
    },
  };
};
