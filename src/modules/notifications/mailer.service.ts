import nodemailer from "nodemailer";

import { env } from "../../config/env.config.js";
import { logger } from "../../lib/logger.js";
import {
  buildAbandonedCartRecoveryEmailTemplate,
  buildOrderConfirmationEmailTemplate,
  buildOrderStatusUpdateEmailTemplate,
  buildProductRetargetingEmailTemplate,
  getBrandLogoAttachments,
  type OrderEmailPayload,
} from "./email-templates.js";
import type { OrderStatus } from "../../generated/prisma/client.js";

export const hasSmtpConfiguration = (): boolean =>
  Boolean(
    env.SMTP_HOST &&
      env.SMTP_PORT &&
      env.SMTP_USER &&
      env.SMTP_PASS &&
      env.EMAIL_FROM,
  );

export const createSmtpTransporter = () =>
  nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_PORT === 465,
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    auth: {
      user: env.SMTP_USER,
      pass: env.SMTP_PASS,
    },
  });

const sendNonCriticalEmail = async (input: {
  to: string;
  subject: string;
  text: string;
  html: string;
}): Promise<boolean> => {
  if (env.NODE_ENV === "test" || !hasSmtpConfiguration()) {
    return false;
  }

  try {
    const transporter = createSmtpTransporter();
    await transporter.sendMail({
      from: env.EMAIL_FROM,
      to: input.to,
      subject: input.subject,
      text: input.text,
      html: input.html,
      attachments: getBrandLogoAttachments(),
    });
    return true;
  } catch (error) {
    logger.warn({ err: error, to: input.to }, "Transactional email failed");
    return false;
  }
};

export const sendOrderConfirmationEmail = async (
  to: string,
  order: OrderEmailPayload,
): Promise<boolean> => {
  const { subject, text, html } = buildOrderConfirmationEmailTemplate(order);
  return sendNonCriticalEmail({ to, subject, text, html });
};

export const sendOrderStatusUpdateEmail = async (input: {
  to: string;
  orderNumber: string;
  customerName: string;
  newStatus: OrderStatus;
  totalAmount: string;
  note?: string | null;
  reviewLinks?: Array<{
    productName: string;
    reviewUrl: string;
  }>;
}): Promise<boolean> => {
  const { subject, text, html } = buildOrderStatusUpdateEmailTemplate(input);
  return sendNonCriticalEmail({ to: input.to, subject, text, html });
};

export const sendAbandonedCartRecoveryEmail = async (input: {
  to: string;
  customerName: string;
  totalAmount: string;
  currency: string;
  items: Array<{
    productName: string;
    variantName: string;
    quantity: number;
    lineTotal: string;
  }>;
  couponCode?: string | null;
  customMessage?: string | null;
}): Promise<boolean> => {
  const { subject, text, html } = buildAbandonedCartRecoveryEmailTemplate({
    customerName: input.customerName,
    totalAmount: input.totalAmount,
    currency: input.currency,
    items: input.items,
    couponCode: input.couponCode,
    customMessage: input.customMessage,
  });
  return sendNonCriticalEmail({ to: input.to, subject, text, html });
};

export const sendProductMarketingEmail = async (input: {
  to: string;
  customerName: string;
  productName: string;
  productUrl: string;
  productPrice?: string | null;
  productImageUrl?: string | null;
  couponCode?: string | null;
  customMessage?: string | null;
}): Promise<boolean> => {
  const { subject, text, html } = buildProductRetargetingEmailTemplate({
    customerName: input.customerName,
    productName: input.productName,
    productUrl: input.productUrl,
    productPrice: input.productPrice,
    productImageUrl: input.productImageUrl,
    couponCode: input.couponCode,
    customMessage: input.customMessage,
  });
  return sendNonCriticalEmail({ to: input.to, subject, text, html });
};
