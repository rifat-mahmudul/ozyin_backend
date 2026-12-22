import { existsSync } from "node:fs";
import path from "node:path";
import type { Attachment } from "nodemailer/lib/mailer/index.js";
import { OrderStatus, OtpPurpose } from "../../generated/prisma/client.js";

const BRAND_LOGO_CID = "ozyin-brand-logo";
const BRAND_LOGO_PATH = path.resolve(process.cwd(), "assets/email-logo.png");

export const getBrandLogoAttachments = (): Attachment[] => {
  if (!existsSync(BRAND_LOGO_PATH)) {
    return [];
  }
  return [
    {
      filename: "ozyin-logo.png",
      path: BRAND_LOGO_PATH,
      cid: BRAND_LOGO_CID,
      contentDisposition: "inline",
    },
  ];
};

const hasBrandLogo = (): boolean => existsSync(BRAND_LOGO_PATH);

const escapeHtml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const renderEmailShell = (options: {
  preheader: string;
  badgeText: string;
  heading: string;
  subheading: string;
  bodyHtml: string;
}): string => `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(options.heading)}</title>
  </head>
  <body style="margin:0;padding:0;background-color:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;color:#111827;-webkit-font-smoothing:antialiased;">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(options.preheader)}</div>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f3f4f6;padding:36px 14px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:580px;background-color:#ffffff;border:1px solid #e5e7eb;border-radius:16px;overflow:hidden;box-shadow:0 4px 18px rgba(15,23,42,0.05);">
            <tr>
              <td style="height:4px;background-color:#fa5100;font-size:0;line-height:0;">&nbsp;</td>
            </tr>
            <tr>
              <td style="padding:26px 32px 20px;border-bottom:1px solid #f1f5f9;">
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                  <tr>
                    <td valign="middle">
                      ${
                        hasBrandLogo()
                          ? `<img src="cid:${BRAND_LOGO_CID}" alt="OZYIN" height="32" style="height:32px;width:auto;display:block;border:0;" />`
                          : `<span style="display:inline-block;color:#111827;font-weight:800;font-size:24px;letter-spacing:1.2px;">OZY<span style="color:#fa5100;">IN</span></span>`
                      }
                    </td>
                    <td align="right" valign="middle">
                      <span style="display:inline-block;background-color:#fff3ec;border:1px solid #ffd8c2;color:#c2410c;font-size:11px;font-weight:700;letter-spacing:0.6px;text-transform:uppercase;padding:5px 11px;border-radius:999px;">
                        ${escapeHtml(options.badgeText)}
                      </span>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>

            <tr>
              <td style="padding:30px 32px 28px;">
                <h1 style="margin:0 0 8px;color:#0f172a;font-size:23px;font-weight:700;line-height:1.3;letter-spacing:-0.02em;">
                  ${escapeHtml(options.heading)}
                </h1>
                <p style="margin:0 0 22px;color:#475569;font-size:14px;line-height:1.6;">
                  ${escapeHtml(options.subheading)}
                </p>
                ${options.bodyHtml}
              </td>
            </tr>

            <tr>
              <td style="background-color:#f9fafb;border-top:1px solid #f1f5f9;padding:22px 32px;text-align:center;">
                <p style="margin:0 0 6px;font-size:12px;font-weight:700;color:#1f2937;">
                  OZYIN &middot; Tech Gear &amp; Accessories
                </p>
                <p style="margin:0 0 8px;font-size:12px;color:#6b7280;line-height:1.5;">
                  Need help with your order? Simply reply to this email and our support team will get back to you.
                </p>
                <p style="margin:0;font-size:11px;color:#9ca3af;">
                  &copy; ${new Date().getFullYear()} OZYIN. All rights reserved.
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

export const buildOtpEmailTemplate = (input: {
  otp: string;
  purpose: OtpPurpose;
  expiresInMinutes: number;
}): { subject: string; text: string; html: string } => {
  const subjectMap: Record<OtpPurpose, string> = {
    ACCOUNT_VERIFICATION: "Verify your OZYIN account",
    LOGIN_VERIFICATION: "Verify your OZYIN sign-in",
    CHECKOUT_VERIFICATION: "Confirm your OZYIN order",
    PASSWORD_RESET: "Reset your OZYIN password",
  };

  const headingMap: Record<OtpPurpose, string> = {
    ACCOUNT_VERIFICATION: "Confirm your email address",
    LOGIN_VERIFICATION: "Confirm it's really you",
    CHECKOUT_VERIFICATION: "Confirm your order",
    PASSWORD_RESET: "Reset your password",
  };

  const detailMap: Record<OtpPurpose, string> = {
    ACCOUNT_VERIFICATION:
      "Welcome to OZYIN! Enter this 6-digit code to verify your email and get your account ready.",
    LOGIN_VERIFICATION:
      "Someone just started signing in to your OZYIN account. Enter this 6-digit code to finish logging in.",
    CHECKOUT_VERIFICATION:
      "You are almost done! Enter this 6-digit code on the checkout page to place your order.",
    PASSWORD_RESET:
      "We got a request to reset your OZYIN password. Enter this code to pick a new one. If you did not ask for this, you can safely ignore this email.",
  };

  const subject = subjectMap[input.purpose];
  const heading = headingMap[input.purpose];
  const detail = detailMap[input.purpose];

  const html = renderEmailShell({
    preheader: `Your OZYIN verification code is ${input.otp}`,
    badgeText: "Security Verification",
    heading,
    subheading: `Valid for ${input.expiresInMinutes} minutes`,
    bodyHtml: `
      <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#334155;">
        ${escapeHtml(detail)}
      </p>
      <div style="margin:20px 0;padding:22px 20px;background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;text-align:center;">
        <div style="font-size:11px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;color:#64748b;margin-bottom:8px;">
          Your 6-Digit Code
        </div>
        <div style="font-family:'Courier New',Courier,monospace;font-size:36px;font-weight:800;letter-spacing:10px;color:#fa5100;padding-left:10px;">
          ${escapeHtml(input.otp)}
        </div>
      </div>
      <div style="margin-top:20px;padding:14px 16px;background-color:#f8fafc;border-left:3px solid #fa5100;border-radius:6px;">
        <p style="margin:0;font-size:12px;line-height:1.5;color:#475569;">
          <strong>Security reminder:</strong> Never share this code with anyone, including staff or delivery riders. This code expires in ${input.expiresInMinutes} minutes.
        </p>
      </div>
    `,
  });

  const text = `OZYIN - ${subject}\n\nYour verification code is: ${input.otp}\nValid for ${input.expiresInMinutes} minutes.\nNever share this code with anyone.`;

  return { subject, text, html };
};

export interface OrderEmailPayload {
  orderNumber: string;
  customerName: string;
  customerPhone: string;
  deliveryZone: string;
  subtotalAmount: string;
  deliveryCharge: string;
  discountAmount: string;
  couponCode?: string | null;
  offerTitle?: string | null;
  totalAmount: string;
  currency: string;
  payment?: { method: string; status: string } | null;
  shippingAddress: {
    street?: string;
    area?: string | null;
    upazila?: string | null;
    district?: string;
    division?: string;
  };
  items: Array<{
    productName: string;
    variantName: string;
    sku: string;
    quantity: number;
    lineTotal: string;
  }>;
}

export const buildOrderConfirmationEmailTemplate = (
  order: OrderEmailPayload,
): { subject: string; text: string; html: string } => {
  const itemRows = order.items
    .map(
      (item) => `
      <tr>
        <td style="padding:10px 0;border-bottom:1px solid #f1f5f9;">
          <div style="font-size:13px;font-weight:600;color:#0f172a;">${escapeHtml(item.productName)}</div>
          <div style="font-size:11px;color:#64748b;">${escapeHtml(item.variantName)} &middot; SKU: ${escapeHtml(item.sku)}</div>
        </td>
        <td align="center" style="padding:10px 8px;border-bottom:1px solid #f1f5f9;font-size:13px;color:#334155;">
          &times;${item.quantity}
        </td>
        <td align="right" style="padding:10px 0;border-bottom:1px solid #f1f5f9;font-size:13px;font-weight:600;color:#0f172a;font-family:'Courier New',monospace;">
          ৳${escapeHtml(item.lineTotal)}
        </td>
      </tr>
    `,
    )
    .join("");

  const addressLine = [
    order.shippingAddress.street,
    order.shippingAddress.area,
    order.shippingAddress.upazila,
    order.shippingAddress.district,
    order.shippingAddress.division,
  ]
    .filter(Boolean)
    .join(", ");

  const subject = `Order Confirmed: ${order.orderNumber} | OZYIN`;

  const html = renderEmailShell({
    preheader: `Thanks ${order.customerName}! Your OZYIN order ${order.orderNumber} for ৳${order.totalAmount} is confirmed.`,
    badgeText: `Order ${order.orderNumber}`,
    heading: `Thanks for shopping with us, ${order.customerName}!`,
    subheading:
      "We received your order and our team is getting it ready for dispatch.",
    bodyHtml: `
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-bottom:20px;background-color:#f8fafc;border:1px solid #e4e7ec;border-radius:12px;">
        <tr>
          <td style="padding:14px 16px;">
            <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.8px;color:#64748b;">Delivery Address</div>
            <div style="margin-top:4px;font-size:13px;font-weight:600;color:#0f172a;">${escapeHtml(order.customerName)} (${escapeHtml(order.customerPhone)})</div>
            <div style="margin-top:2px;font-size:12px;color:#475569;line-height:1.4;">${escapeHtml(addressLine)}</div>
            <div style="margin-top:8px;font-size:12px;color:#334155;">
              <strong>Payment:</strong> ${escapeHtml(order.payment?.method ?? "N/A")} (${escapeHtml(order.payment?.status ?? "PENDING")})
            </div>
          </td>
        </tr>
      </table>

      <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
        <thead>
          <tr>
            <th align="left" style="padding-bottom:8px;border-bottom:2px solid #e4e7ec;font-size:11px;text-transform:uppercase;color:#64748b;">Item</th>
            <th align="center" style="padding-bottom:8px;border-bottom:2px solid #e4e7ec;font-size:11px;text-transform:uppercase;color:#64748b;">Qty</th>
            <th align="right" style="padding-bottom:8px;border-bottom:2px solid #e4e7ec;font-size:11px;text-transform:uppercase;color:#64748b;">Amount</th>
          </tr>
        </thead>
        <tbody>
          ${itemRows}
        </tbody>
      </table>

      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:16px;">
        <tr>
          <td style="padding:4px 0;font-size:13px;color:#64748b;">Subtotal</td>
          <td align="right" style="padding:4px 0;font-size:13px;color:#0f172a;">৳${escapeHtml(order.subtotalAmount)}</td>
        </tr>
        <tr>
          <td style="padding:4px 0;font-size:13px;color:#64748b;">Delivery (${escapeHtml(order.deliveryZone === "INSIDE_DHAKA" ? "Inside Dhaka" : "Outside Dhaka")})</td>
          <td align="right" style="padding:4px 0;font-size:13px;color:#0f172a;">৳${escapeHtml(order.deliveryCharge)}</td>
        </tr>
        ${
          Number(order.discountAmount) > 0
            ? `<tr>
          <td style="padding:4px 0;font-size:13px;color:#059669;">Savings${order.offerTitle ? ` (${escapeHtml(order.offerTitle)})` : order.couponCode ? ` (${escapeHtml(order.couponCode)})` : ""}</td>
          <td align="right" style="padding:4px 0;font-size:13px;font-weight:600;color:#059669;">-৳${escapeHtml(order.discountAmount)}</td>
        </tr>`
            : ""
        }
        <tr>
          <td style="padding-top:12px;border-top:2px solid #0f172a;font-size:15px;font-weight:700;color:#0f172a;">Total (${escapeHtml(order.currency)})</td>
          <td align="right" style="padding-top:12px;border-top:2px solid #0f172a;font-size:16px;font-weight:800;color:#fa5100;font-family:'Courier New',monospace;">৳${escapeHtml(order.totalAmount)}</td>
        </tr>
      </table>
    `,
  });

  const text = `Hi ${order.customerName}, your OZYIN order ${order.orderNumber} is confirmed. Total: BDT ${order.totalAmount}. We will let you know as soon as it ships.`;
  return { subject, text, html };
};

export const buildOrderStatusUpdateEmailTemplate = (input: {
  orderNumber: string;
  customerName: string;
  newStatus: OrderStatus;
  totalAmount: string;
  note?: string | null;
  reviewLinks?: Array<{
    productName: string;
    reviewUrl: string;
  }>;
}): { subject: string; text: string; html: string } => {
  const statusHeadlineMap: Record<OrderStatus, string> = {
    PENDING: "Order Received",
    CONFIRMED: "Order Confirmed",
    PROCESSING: "Order Being Prepared",
    PACKED: "Order Packed & Ready",
    SHIPPED: "Order Dispatched via Courier",
    DELIVERED: "Order Delivered",
    CANCELLED: "Order Cancelled",
    RETURN_REQUESTED: "Return Request Received",
    RETURNED: "Order Returned",
    REFUNDED: "Order Refunded",
  };

  const headline = statusHeadlineMap[input.newStatus] ?? input.newStatus;
  const subject =
    input.newStatus === OrderStatus.DELIVERED && (input.reviewLinks?.length ?? 0) > 0
      ? `Delivered! Share your review for ${input.orderNumber} | OZYIN`
      : `${headline}: ${input.orderNumber} | OZYIN`;

  const reviewSectionHtml =
    input.newStatus === OrderStatus.DELIVERED && (input.reviewLinks?.length ?? 0) > 0
      ? `
      <div style="margin-top:20px;padding:18px 20px;background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;">
        <div style="font-size:14px;font-weight:700;color:#0f172a;">How was your order? Leave a Verified Review</div>
        <p style="margin:6px 0 12px;font-size:13px;color:#475569;line-height:1.5;">
          Since your parcel has been delivered, you can now rate and review the product(s) you purchased:
        </p>
        ${input.reviewLinks!
          .map(
            (item) => `
            <div style="margin-bottom:8px;">
              <a href="${escapeHtml(item.reviewUrl)}" style="display:inline-block;padding:10px 16px;background-color:#fa5100;color:#ffffff;font-size:12px;font-weight:700;text-decoration:none;border-radius:8px;">
                Review ${escapeHtml(item.productName)} &rarr;
              </a>
            </div>
          `,
          )
          .join("")}
      </div>`
      : "";

  const html = renderEmailShell({
    preheader: `Your order ${input.orderNumber} status is now ${input.newStatus}.`,
    badgeText: `Order ${input.orderNumber}`,
    heading: headline,
    subheading: `Hi ${input.customerName}, here is a live update on your OZYIN order.`,
    bodyHtml: `
      <div style="padding:18px 20px;background-color:#fff1ea;border:1px solid #ffd4bf;border-radius:12px;margin-bottom:20px;">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.8px;color:#df4800;">Current Status</div>
        <div style="margin-top:4px;font-size:20px;font-weight:800;color:#0f172a;">${escapeHtml(input.newStatus)}</div>
        ${
          input.note
            ? `<p style="margin:10px 0 0;font-size:13px;color:#334155;line-height:1.5;">${escapeHtml(input.note)}</p>`
            : ""
        }
      </div>
      <p style="margin:0;font-size:13px;color:#475569;line-height:1.6;">
        Order Total: <strong style="color:#0f172a;">৳${escapeHtml(input.totalAmount)} BDT</strong>
      </p>
      ${reviewSectionHtml}
    `,
  });

  const reviewText =
    input.newStatus === OrderStatus.DELIVERED && (input.reviewLinks?.length ?? 0) > 0
      ? `\n\nShare a verified review:\n${input.reviewLinks!.map((r) => `- ${r.productName}: ${r.reviewUrl}`).join("\n")}`
      : "";

  const text = `OZYIN - Order ${input.orderNumber} is now ${input.newStatus}.${input.note ? ` Note: ${input.note}` : ""}${reviewText}`;
  return { subject, text, html };
};

export const buildAbandonedCartRecoveryEmailTemplate = (input: {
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
}): { subject: string; text: string; html: string } => {
  const subject = input.couponCode
    ? `Complete your OZYIN order with ${input.couponCode} | OZYIN`
    : "You left items in your OZYIN cart. Complete your order";

  const rowsHtml = input.items
    .map(
      (item) => `
      <tr>
        <td style="padding:10px 0;border-bottom:1px solid #f1f5f9;font-size:13px;color:#0f172a;">
          <div style="font-weight:600;">${escapeHtml(item.productName)}</div>
          <div style="font-size:11px;color:#64748b;margin-top:2px;">${escapeHtml(item.variantName)} &times; ${item.quantity}</div>
        </td>
        <td align="right" style="padding:10px 0;border-bottom:1px solid #f1f5f9;font-size:13px;font-weight:600;color:#0f172a;font-family:'Courier New',monospace;">
          ৳${escapeHtml(item.lineTotal)}
        </td>
      </tr>`,
    )
    .join("");

  const couponBlock = input.couponCode
    ? `
      <div style="margin:20px 0;padding:18px 20px;background-color:#fff1ea;border:1px solid #ffd4bf;border-radius:12px;text-align:center;">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#df4800;">Special Checkout Code</div>
        <div style="margin-top:6px;font-family:'Courier New',monospace;font-size:24px;font-weight:800;letter-spacing:3px;color:#0f172a;">${escapeHtml(input.couponCode)}</div>
        <div style="margin-top:4px;font-size:12px;color:#64748b;">Apply this code at checkout before stock runs out.</div>
      </div>`
    : "";

  const html = renderEmailShell({
    preheader: `Hi ${input.customerName}, your OZYIN items (৳${input.totalAmount}) are waiting.`,
    badgeText: "Cart Reminder",
    heading: "Your OZYIN Items Are Still Waiting",
    subheading: `Hi ${input.customerName}, pick up right where you left off.`,
    bodyHtml: `
      ${
        input.customMessage
          ? `<p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#334155;">${escapeHtml(input.customMessage)}</p>`
          : `<p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#334155;">We noticed you didn&apos;t finish checking out. Popular items sell out quickly in our warehouse, so we saved your summary below.</p>`
      }
      ${couponBlock}
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-bottom:16px;">
        ${rowsHtml}
        <tr>
          <td style="padding-top:12px;font-size:14px;font-weight:700;color:#0f172a;">Saved Total (${escapeHtml(input.currency)})</td>
          <td align="right" style="padding-top:12px;font-size:15px;font-weight:800;color:#fa5100;font-family:'Courier New',monospace;">৳${escapeHtml(input.totalAmount)}</td>
        </tr>
      </table>
    `,
  });

  const text = `Hi ${input.customerName}, you left items worth BDT ${input.totalAmount} in your OZYIN cart.${input.couponCode ? ` Use code: ${input.couponCode}.` : ""}`;
  return { subject, text, html };
};

export const buildProductRetargetingEmailTemplate = (input: {
  customerName: string;
  productName: string;
  productUrl: string;
  productPrice?: string | null;
  productImageUrl?: string | null;
  couponCode?: string | null;
  customMessage?: string | null;
}): { subject: string; text: string; html: string } => {
  const subject = input.couponCode
    ? `Exclusive code ${input.couponCode} for ${input.productName} | OZYIN`
    : `${input.productName} is waiting for you at OZYIN`;

  const imageBlock = input.productImageUrl
    ? `<div style="margin:0 0 18px;text-align:center;"><img src="${escapeHtml(input.productImageUrl)}" alt="${escapeHtml(input.productName)}" style="max-width:100%;max-height:220px;border-radius:12px;border:1px solid #e2e8f0;object-fit:cover;" /></div>`
    : "";

  const couponBlock = input.couponCode
    ? `
      <div style="margin:20px 0;padding:18px 20px;background-color:#fff1ea;border:1px solid #ffd4bf;border-radius:12px;text-align:center;">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#df4800;">Special Offer Code</div>
        <div style="margin-top:6px;font-family:'Courier New',monospace;font-size:24px;font-weight:800;letter-spacing:3px;color:#0f172a;">${escapeHtml(input.couponCode)}</div>
        <div style="margin-top:4px;font-size:12px;color:#64748b;">Apply this code at checkout while stock lasts.</div>
      </div>`
    : "";

  const html = renderEmailShell({
    preheader: `Hi ${input.customerName}, take another look at ${input.productName}.`,
    badgeText: "Picked For You",
    heading: input.productName,
    subheading: `Hi ${input.customerName}, still interested?`,
    bodyHtml: `
      ${imageBlock}
      ${
        input.customMessage
          ? `<p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#334155;">${escapeHtml(input.customMessage)}</p>`
          : `<p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#334155;">We noticed you checked out <strong>${escapeHtml(input.productName)}</strong> recently. Stock moves fast in our warehouse, so grab yours before it sells out.</p>`
      }
      ${
        input.productPrice
          ? `<p style="margin:0 0 16px;font-size:14px;font-weight:700;color:#0f172a;">Starting at <span style="color:#fa5100;font-family:'Courier New',monospace;">৳${escapeHtml(input.productPrice)}</span></p>`
          : ""
      }
      ${couponBlock}
      <div style="margin:24px 0 8px;text-align:center;">
        <a href="${escapeHtml(input.productUrl)}" style="display:inline-block;background-color:#fa5100;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 28px;border-radius:10px;">
          View Product &amp; Order Now
        </a>
      </div>
    `,
  });

  const text = `Hi ${input.customerName}, take another look at ${input.productName}${input.productPrice ? ` (৳${input.productPrice})` : ""}: ${input.productUrl}${input.couponCode ? `. Use promo code: ${input.couponCode}` : ""}`;
  return { subject, text, html };
};
