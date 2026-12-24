import { randomBytes, randomUUID } from "node:crypto";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import {
  CheckoutStatus,
  OrderStatus,
  OtpChannel,
  OtpPurpose,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  ProductStatus,
  UserStatus,
} from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/ApiError.js";
import { normalizeBangladeshPhone } from "../../utils/phone.js";
import { assertNotDisposableEmail } from "../../utils/disposable-email.js";
import {
  consumeCouponInTx,
  validateCouponForCheckout,
} from "../coupons/coupon.service.js";
import { evaluateBundlesForItems } from "../bundles/bundle.service.js";
import { publishRealtimeNotification } from "../notifications/realtime-notification.service.js";
import { getActiveFlashSaleMap } from "../flash-sales/flash-sale.service.js";
import { reserveStockInTx } from "../inventory/inventory.service.js";
import { sendOrderConfirmationEmail } from "../notifications/mailer.service.js";
import { sendOrderConfirmedSms } from "../notifications/sms.service.js";
import {
  isBkashGatewayConfigured,
  signBkashOrderToken,
} from "../payments/bkash.service.js";
import {
  consumeOfferInTx,
  evaluateBestAutoOffer,
} from "../offers/offer.service.js";
import { requestOtp } from "../otp/otp-orchestrator.service.js";
import {
  throwOtpVerificationError,
  verifyAndConsumeOtpInTx,
} from "../otp/otp.service.js";
import { checkCheckoutPhoneRisk } from "../risk/risk.service.js";
import { getStoreSettings } from "../settings/setting.service.js";
import {
  ConfirmCheckoutInput,
  InitiateCheckoutInput,
} from "./checkout.validation.js";

const CHECKOUT_SESSION_EXPIRY_MINUTES = 15;

interface SnapshotItem {
  variantId: string;
  flashSaleId?: string | null;
  productName: string;
  variantName: string;
  sku: string;
  unitPrice: string;
  quantity: number;
  lineTotal: string;
}

interface ShippingAddressSnapshot {
  fullName: string;
  phone: string;
  division: string;
  district: string;
  upazila?: string | null;
  area?: string | null;
  street: string;
  postalCode?: string | null;
}

const generateOrderNumber = (): string => {
  const now = new Date();
  const datePart = now.toISOString().slice(0, 10).replace(/-/g, "");
  const randomPart = randomBytes(3).toString("hex").toUpperCase();
  return `OZY-${datePart}-${randomPart}`;
};

const consolidateRequestedItems = (
  items: Array<{ variantId: string; quantity: number }>,
): Array<{ variantId: string; quantity: number }> => {
  const map = new Map<string, number>();
  for (const item of items) {
    map.set(item.variantId, (map.get(item.variantId) ?? 0) + item.quantity);
  }
  return Array.from(map.entries()).map(([variantId, quantity]) => ({
    variantId,
    quantity,
  }));
};

export const initiateCheckout = async (
  input: InitiateCheckoutInput,
  context: {
    userId?: string;
    guestCartToken?: string;
    clientIp?: string;
  },
) => {
  if (input.customer?.email) {
    await assertNotDisposableEmail(input.customer.email);
  }

  if (input.idempotencyKey) {
    const existingSession = await prisma.checkoutSession.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
      select: { id: true, status: true },
    });

    if (existingSession) {
      throw new ApiError(
        HTTP_STATUS.CONFLICT,
        "A checkout attempt with this idempotency key already exists.",
      );
    }
  }

  // 1. Validate store settings (delivery charge & enabled payment methods)
  const settings = await getStoreSettings();

  if (
    input.paymentMethod === PaymentMethod.COD &&
    !settings.codEnabled
  ) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Cash on Delivery is currently disabled.",
    );
  }

  if (
    input.paymentMethod === PaymentMethod.BKASH &&
    !settings.advancePaymentEnabled &&
    !isBkashGatewayConfigured()
  ) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "bKash payment is currently disabled.",
    );
  }

  if (
    input.paymentMethod === PaymentMethod.NAGAD &&
    !settings.advancePaymentEnabled
  ) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Advance mobile payment is currently disabled.",
    );
  }

  if (
    settings.requireAdvanceDeliveryCharge &&
    input.paymentMethod === PaymentMethod.COD &&
    !input.customerTransactionRef &&
    !input.paymentScreenshotUrl &&
    !isBkashGatewayConfigured()
  ) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Advance delivery charge payment via bKash is required for Cash on Delivery orders.",
    );
  }

  // 2. Resolve items from explicit payload or active cart
  let cartId: string | undefined;
  let requestedItems: Array<{ variantId: string; quantity: number }>;

  if (input.items && input.items.length > 0) {
    requestedItems = consolidateRequestedItems(input.items);
  } else {
    const cart = context.userId
      ? await prisma.cart.findUnique({
          where: { userId: context.userId },
          include: { items: true },
        })
      : context.guestCartToken
        ? await prisma.cart.findUnique({
            where: { guestToken: context.guestCartToken },
            include: { items: true },
          })
        : null;

    if (!cart || cart.items.length === 0) {
      throw new ApiError(
        HTTP_STATUS.BAD_REQUEST,
        "Your cart is empty. Add items before checking out.",
      );
    }

    cartId = cart.id;
    requestedItems = cart.items.map((item) => ({
      variantId: item.variantId,
      quantity: item.quantity,
    }));
  }

  const totalRequestedQuantity = requestedItems.reduce(
    (sum, item) => sum + item.quantity,
    0,
  );
  if (totalRequestedQuantity > settings.maxOrderQuantity) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      `Maximum ${settings.maxOrderQuantity} total unit(s) allowed per order. Your cart currently has ${totalRequestedQuantity}.`,
    );
  }

  // 3. Validate variants and compute authoritative BDT prices
  const variantIds = requestedItems.map((i) => i.variantId);
  const variants = await prisma.productVariant.findMany({
    where: { id: { in: variantIds } },
    select: {
      id: true,
      name: true,
      sku: true,
      price: true,
      isActive: true,
      product: {
        select: { name: true, status: true },
      },
      inventory: {
        select: {
          quantity: true,
          reservedQuantity: true,
          trackInventory: true,
          allowBackorder: true,
        },
      },
    },
  });

  const flashSaleMap = await getActiveFlashSaleMap(variantIds);
  const variantMap = new Map(variants.map((v) => [v.id, v]));
  const itemsSnapshot: SnapshotItem[] = [];
  const bundleLines: Array<{
    variantId: string;
    quantity: number;
    unitPrice: Prisma.Decimal;
  }> = [];
  let subtotal = new Prisma.Decimal(0);

  for (const reqItem of requestedItems) {
    const variant = variantMap.get(reqItem.variantId);
    if (
      !variant ||
      !variant.isActive ||
      variant.product.status !== ProductStatus.ACTIVE
    ) {
      throw new ApiError(
        HTTP_STATUS.BAD_REQUEST,
        "One or more selected products are no longer available.",
      );
    }

    const inv = variant.inventory;
    if (inv && inv.trackInventory && !inv.allowBackorder) {
      const available = Math.max(0, inv.quantity - inv.reservedQuantity);
      if (reqItem.quantity > available) {
        throw new ApiError(
          HTTP_STATUS.CONFLICT,
          `Insufficient stock for ${variant.product.name} (${variant.name}).`,
        );
      }
    }

    const flash = flashSaleMap.get(variant.id);
    if (flash) {
      if (
        flash.maxQtyPerOrder !== null &&
        reqItem.quantity > flash.maxQtyPerOrder
      ) {
        throw new ApiError(
          HTTP_STATUS.BAD_REQUEST,
          `Flash deal "${flash.flashSaleName}" limits ${variant.product.name} to ${flash.maxQtyPerOrder} unit(s) per order.`,
        );
      }
      if (flash.remainingCap !== null && reqItem.quantity > flash.remainingCap) {
        throw new ApiError(
          HTTP_STATUS.CONFLICT,
          `Only ${flash.remainingCap} unit(s) left under flash deal "${flash.flashSaleName}".`,
        );
      }
    }

    const effectiveUnitPrice = flash ? flash.salePrice : variant.price;
    const lineTotal = effectiveUnitPrice.mul(reqItem.quantity);
    subtotal = subtotal.add(lineTotal);
    bundleLines.push({
      variantId: variant.id,
      quantity: reqItem.quantity,
      unitPrice: effectiveUnitPrice,
    });

    itemsSnapshot.push({
      variantId: variant.id,
      flashSaleId: flash?.flashSaleId ?? null,
      productName: variant.product.name,
      variantName: variant.name,
      sku: variant.sku,
      unitPrice: effectiveUnitPrice.toFixed(2),
      quantity: reqItem.quantity,
      lineTotal: lineTotal.toFixed(2),
    });
  }

  // 4. Resolve customer account & shipping address
  let userId: string | undefined;
  let customerName: string;
  let customerEmail: string;
  let customerPhone: string;
  let shippingAddress: ShippingAddressSnapshot;
  let isGuestCheckout = false;
  let createdGuestUserId: string | null = null;
  let pendingNewGuestUser: {
    name: string;
    email: string;
  } | null = null;

  if (context.userId) {
    const user = await prisma.user.findUnique({
      where: { id: context.userId },
      select: { id: true, name: true, email: true, phone: true, status: true },
    });

    if (!user || user.status !== UserStatus.ACTIVE) {
      throw new ApiError(HTTP_STATUS.FORBIDDEN, "Your account is not active.");
    }

    if (input.addressId) {
      const savedAddress = await prisma.address.findFirst({
        where: { id: input.addressId, userId: user.id },
      });

      if (!savedAddress) {
        throw new ApiError(HTTP_STATUS.NOT_FOUND, "Saved address not found.");
      }

      shippingAddress = {
        fullName: savedAddress.fullName,
        phone: savedAddress.phone,
        division: savedAddress.division,
        district: savedAddress.district,
        upazila: savedAddress.upazila,
        area: savedAddress.area,
        street: savedAddress.street,
        postalCode: savedAddress.postalCode,
      };
    } else if (input.shippingAddress) {
      shippingAddress = input.shippingAddress;

      if (input.saveAddress) {
        const count = await prisma.address.count({ where: { userId: user.id } });
        await prisma.address.create({
          data: {
            userId: user.id,
            fullName: shippingAddress.fullName,
            phone: shippingAddress.phone,
            division: shippingAddress.division,
            district: shippingAddress.district,
            upazila: shippingAddress.upazila ?? undefined,
            area: shippingAddress.area ?? undefined,
            street: shippingAddress.street,
            postalCode: shippingAddress.postalCode ?? undefined,
            isDefault: count === 0,
          },
        });
      }
    } else {
      throw new ApiError(
        HTTP_STATUS.BAD_REQUEST,
        "Please select a saved address or provide a shipping address.",
      );
    }

    userId = user.id;
    customerName = shippingAddress.fullName || user.name;
    customerEmail = user.email;
    customerPhone = shippingAddress.phone || user.phone || "";

    if (customerPhone) {
      await checkCheckoutPhoneRisk(customerPhone, input.paymentMethod);
    }
    if (user.phone && user.phone !== customerPhone) {
      await checkCheckoutPhoneRisk(user.phone, input.paymentMethod);
    }
  } else {
    isGuestCheckout = true;

    if (!input.customer || !input.shippingAddress) {
      throw new ApiError(
        HTTP_STATUS.BAD_REQUEST,
        "Customer contact information and shipping address are required for guest checkout.",
      );
    }

    const { name, email, phone } = input.customer;
    shippingAddress = input.shippingAddress;

    await checkCheckoutPhoneRisk(phone, input.paymentMethod);
    if (shippingAddress.phone !== phone) {
      await checkCheckoutPhoneRisk(shippingAddress.phone, input.paymentMethod);
    }

    const [existingByEmail, existingByPhone] = await Promise.all([
      prisma.user.findUnique({
        where: { email },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          password: true,
          status: true,
        },
      }),
      prisma.user.findUnique({
        where: { phone },
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          password: true,
          status: true,
        },
      }),
    ]);

    if (
      existingByEmail &&
      existingByPhone &&
      existingByEmail.id !== existingByPhone.id
    ) {
      throw new ApiError(
        HTTP_STATUS.CONFLICT,
        "Email and phone belong to different accounts. Please log in or check your details.",
      );
    }

    const existing = existingByEmail ?? existingByPhone;
    if (existing) {
      if (
        existing.status === UserStatus.BLOCKED ||
        existing.status === UserStatus.INACTIVE
      ) {
        throw new ApiError(
          HTTP_STATUS.FORBIDDEN,
          "This account is not active. Please contact support.",
        );
      }

      if (existing.email !== email) {
        throw new ApiError(
          HTTP_STATUS.CONFLICT,
          "An account with this phone number already exists under another email. Please log in.",
        );
      }

      if (
        existing.password !== null ||
        existing.status !== UserStatus.PENDING_VERIFICATION
      ) {
        throw new ApiError(
          HTTP_STATUS.CONFLICT,
          "An account with this email already exists. Please log in to place your order.",
        );
      }

      userId = existing.id;
      customerEmail = existing.email;
      customerName = name;
      customerPhone = phone;
    } else {
      customerEmail = email;
      customerName = name;
      customerPhone = phone;
      pendingNewGuestUser = { name, email };
    }
  }

  // 5. Calculate delivery, promo offer / coupon discount & total
  const baseDeliveryCharge =
    input.deliveryZone === "INSIDE_DHAKA"
      ? settings.insideDhakaDeliveryCharge
      : settings.outsideDhakaDeliveryCharge;

  let couponId: string | null = null;
  let couponCode: string | null = null;
  let couponDiscount = new Prisma.Decimal(0);

  if (input.couponCode) {
    const validatedCoupon = await validateCouponForCheckout({
      code: input.couponCode,
      subtotal,
      userId,
      customerEmail,
      customerPhone,
    });
    couponId = validatedCoupon.coupon.id;
    couponCode = validatedCoupon.coupon.code;
    couponDiscount = validatedCoupon.discountAmount;
  }

  let offerId: string | null = null;
  let offerTitle: string | null = null;
  let freeDeliveryApplied = false;
  let offerDiscount = new Prisma.Decimal(0);

  const matchedOffer = await evaluateBestAutoOffer({
    subtotal,
    userId,
    customerEmail,
    customerPhone,
  });

  const offerBenefit = matchedOffer
    ? matchedOffer.discountAmount.add(
        matchedOffer.freeDelivery ? baseDeliveryCharge : new Prisma.Decimal(0),
      )
    : new Prisma.Decimal(0);

  const useOffer =
    Boolean(matchedOffer) &&
    (!couponId || offerBenefit.gte(couponDiscount));

  if (matchedOffer && useOffer) {
    offerId = matchedOffer.offer.id;
    offerTitle = matchedOffer.offer.title;
    freeDeliveryApplied = matchedOffer.freeDelivery;
    offerDiscount = matchedOffer.discountAmount;
    couponId = null;
    couponCode = null;
    couponDiscount = new Prisma.Decimal(0);
  }

  const bundleEval = await evaluateBundlesForItems(bundleLines);
  const bundleId = bundleEval.appliedBundle?.bundleId ?? null;
  const bundleName = bundleEval.appliedBundle?.bundleName ?? null;
  const bundleDiscount =
    bundleEval.appliedBundle?.discountAmount ?? new Prisma.Decimal(0);

  const freeThreshold = settings.freeDeliveryThreshold;
  const thresholdFreeDelivery =
    freeThreshold !== null &&
    freeThreshold.gt(0) &&
    subtotal.gte(freeThreshold);

  if (thresholdFreeDelivery) {
    freeDeliveryApplied = true;
  }

  const deliveryCharge = freeDeliveryApplied
    ? new Prisma.Decimal(0)
    : baseDeliveryCharge;
  const promoDiscount = useOffer ? offerDiscount : couponDiscount;
  const discountAmount = Prisma.Decimal.min(
    subtotal,
    bundleDiscount.add(promoDiscount),
  ).toDecimalPlaces(2);
  const totalAmount = subtotal.add(deliveryCharge).sub(discountAmount);

  if (
    input.paymentMethod === PaymentMethod.COD &&
    settings.maxCodOrderAmount !== null &&
    settings.maxCodOrderAmount.gt(0) &&
    totalAmount.gt(settings.maxCodOrderAmount)
  ) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      `Cash on Delivery is capped at ৳${settings.maxCodOrderAmount.toFixed(0)} per order. Please pay via bKash for larger orders.`,
    );
  }

  const otpChannel =
    settings.checkoutOtpChannel === OtpChannel.SMS &&
    normalizeBangladeshPhone(customerPhone)
      ? OtpChannel.SMS
      : OtpChannel.EMAIL;
  const otpDestination =
    otpChannel === OtpChannel.SMS ? customerPhone : customerEmail;
  if (!otpDestination) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "A valid mobile phone or email is required for checkout OTP verification.",
    );
  }

  const expiresAt = new Date(
    Date.now() + CHECKOUT_SESSION_EXPIRY_MINUTES * 60 * 1000,
  );

  // 6. Create guest user (if new) + CheckoutSession & issue context-bound CHECKOUT_VERIFICATION OTP
  const session = await prisma.$transaction(async (tx) => {
    let resolvedUserId = userId;
    if (!resolvedUserId && pendingNewGuestUser) {
      const createdUser = await tx.user.create({
        data: {
          name: pendingNewGuestUser.name,
          email: pendingNewGuestUser.email,
          phone: null,
          password: null,
          status: UserStatus.PENDING_VERIFICATION,
        },
        select: { id: true },
      });
      resolvedUserId = createdUser.id;
      createdGuestUserId = createdUser.id;
    }

    if (!resolvedUserId) {
      throw new ApiError(
        HTTP_STATUS.INTERNAL_SERVER_ERROR,
        "Unable to resolve customer account for checkout.",
      );
    }

    return tx.checkoutSession.create({
      data: {
        userId: resolvedUserId,
        cartId,
        couponId,
        couponCode,
        offerId,
        offerTitle,
        bundleId,
        bundleName,
        bundleDiscount,
        freeDeliveryApplied,
        utmSource: input.utmSource?.trim() || null,
        utmMedium: input.utmMedium?.trim() || null,
        utmCampaign: input.utmCampaign?.trim() || null,
        referrerUrl: input.referrerUrl?.trim() || null,
        idempotencyKey: input.idempotencyKey,
        isGuestCheckout,
        customerName,
        customerEmail,
        customerPhone,
        otpChannel,
        initiatedIp: context.clientIp || null,
        deliveryZone: input.deliveryZone,
        shippingAddress: shippingAddress as unknown as Prisma.InputJsonValue,
        itemsSnapshot: itemsSnapshot as unknown as Prisma.InputJsonValue,
        paymentMethod: input.paymentMethod,
        customerTxRef: input.customerTransactionRef,
        paymentProofUrl: input.paymentScreenshotUrl,
        customerNote: input.customerNote,
        subtotalAmount: subtotal,
        deliveryCharge,
        discountAmount,
        totalAmount,
        expiresAt,
      },
    });
  });

  try {
    const verification = await requestOtp({
      userId: session.userId,
      purpose: OtpPurpose.CHECKOUT_VERIFICATION,
      channel: otpChannel,
      destination: otpDestination,
      contextId: session.id,
    });

    return {
      checkoutSessionId: session.id,
      expiresAt: session.expiresAt,
      summary: {
        items: itemsSnapshot,
        subtotalAmount: subtotal.toFixed(2),
        deliveryCharge: deliveryCharge.toFixed(2),
        discountAmount: discountAmount.toFixed(2),
        bundleDiscount: bundleDiscount.toFixed(2),
        totalAmount: totalAmount.toFixed(2),
        couponCode,
        offerTitle,
        bundleName,
        freeDeliveryApplied,
        currency: settings.currency,
        deliveryZone: session.deliveryZone,
        paymentMethod: session.paymentMethod,
      },
      verification: {
        channel: otpChannel,
        destination: otpDestination,
        challengeId: verification.challengeId,
        expiresAt: verification.expiresAt,
        maxResends: settings.maxOtpResendsPerSession,
      },
    };
  } catch (error) {
    await prisma.checkoutSession
      .update({
        where: { id: session.id },
        data: { status: CheckoutStatus.EXPIRED },
      })
      .catch(() => undefined);

    if (createdGuestUserId) {
      await prisma.user
        .deleteMany({
          where: {
            id: createdGuestUserId,
            status: UserStatus.PENDING_VERIFICATION,
            emailVerifiedAt: null,
          },
        })
        .catch(() => undefined);
    }

    throw error;
  }
};

export const resendCheckoutOtp = async (
  sessionId: string,
  requesterUserId?: string,
  clientIp?: string,
) => {
  const session = await prisma.checkoutSession.findUnique({
    where: { id: sessionId },
    select: {
      id: true,
      userId: true,
      isGuestCheckout: true,
      customerEmail: true,
      customerPhone: true,
      otpChannel: true,
      otpResendCount: true,
      status: true,
      expiresAt: true,
    },
  });

  if (!session) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Checkout session not found.");
  }

  if (
    (!session.isGuestCheckout && session.userId !== requesterUserId) ||
    (requesterUserId && session.userId !== requesterUserId)
  ) {
    throw new ApiError(
      HTTP_STATUS.FORBIDDEN,
      "You do not have access to this checkout session.",
    );
  }

  if (session.status !== CheckoutStatus.PENDING_OTP) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "Checkout session is no longer awaiting OTP verification.",
    );
  }

  const now = new Date();
  if (session.expiresAt <= now) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Checkout session has expired. Please start checkout again.",
    );
  }

  const settings = await getStoreSettings();
  const maxResends = settings.maxOtpResendsPerSession;
  const claim = await prisma.checkoutSession.updateMany({
    where: {
      id: session.id,
      status: CheckoutStatus.PENDING_OTP,
      expiresAt: { gt: now },
      otpResendCount: { lt: maxResends },
    },
    data: {
      otpResendCount: { increment: 1 },
      ...(clientIp ? { lastOtpSentIp: clientIp } : {}),
    },
  });

  if (claim.count !== 1) {
    throw new ApiError(
      HTTP_STATUS.TOO_MANY_REQUESTS,
      maxResends <= 0
        ? "OTP resending is disabled for checkout sessions. Please start checkout again."
        : `Maximum OTP resend limit (${maxResends}) reached for this checkout session. Please start a new checkout.`,
    );
  }

  const destination =
    session.otpChannel === OtpChannel.SMS
      ? session.customerPhone
      : session.customerEmail;

  try {
    const verification = await requestOtp({
      userId: session.userId,
      purpose: OtpPurpose.CHECKOUT_VERIFICATION,
      channel: session.otpChannel,
      destination,
      contextId: session.id,
    });

    return {
      checkoutSessionId: session.id,
      verification: {
        channel: session.otpChannel,
        destination,
        challengeId: verification.challengeId,
        expiresAt: verification.expiresAt,
        resendsUsed: session.otpResendCount + 1,
        maxResends,
      },
    };
  } catch (err) {
    await prisma.checkoutSession
      .update({
        where: { id: session.id },
        data: { otpResendCount: { decrement: 1 } },
      })
      .catch(() => undefined);
    throw err;
  }
};

export const confirmCheckoutOrder = async (
  sessionId: string,
  input: ConfirmCheckoutInput,
  requesterUserId?: string,
) => {
  const session = await prisma.checkoutSession.findUnique({
    where: { id: sessionId },
  });

  if (!session) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Checkout session not found.");
  }

  if (
    (!session.isGuestCheckout && session.userId !== requesterUserId) ||
    (requesterUserId && session.userId !== requesterUserId)
  ) {
    throw new ApiError(
      HTTP_STATUS.FORBIDDEN,
      "You do not have access to this checkout session.",
    );
  }

  if (session.status === CheckoutStatus.COMPLETED) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "This checkout session has already been completed.",
    );
  }

  const [sessionUser, liveSettings] = await Promise.all([
    prisma.user.findUnique({
      where: { id: session.userId },
      select: { id: true, status: true, phone: true },
    }),
    getStoreSettings(),
  ]);

  if (
    !sessionUser ||
    (!session.isGuestCheckout && sessionUser.status !== UserStatus.ACTIVE) ||
    sessionUser.status === UserStatus.BLOCKED ||
    sessionUser.status === UserStatus.INACTIVE
  ) {
    throw new ApiError(
      HTTP_STATUS.FORBIDDEN,
      "This account is not permitted to complete checkout.",
    );
  }

  if (session.paymentMethod === PaymentMethod.COD && !liveSettings.codEnabled) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Cash on Delivery is currently disabled.",
    );
  }
  if (
    session.paymentMethod === PaymentMethod.BKASH &&
    !liveSettings.advancePaymentEnabled &&
    !isBkashGatewayConfigured()
  ) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "bKash payment is currently disabled.",
    );
  }
  if (
    session.paymentMethod === PaymentMethod.NAGAD &&
    !liveSettings.advancePaymentEnabled
  ) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Advance mobile payment is currently disabled.",
    );
  }
  if (
    liveSettings.requireAdvanceDeliveryCharge &&
    session.paymentMethod === PaymentMethod.COD &&
    !session.customerTxRef &&
    !session.paymentProofUrl &&
    !isBkashGatewayConfigured()
  ) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Advance delivery charge payment via bKash is required for Cash on Delivery orders.",
    );
  }

  await checkCheckoutPhoneRisk(session.customerPhone, session.paymentMethod);
  if (sessionUser.phone && sessionUser.phone !== session.customerPhone) {
    await checkCheckoutPhoneRisk(sessionUser.phone, session.paymentMethod);
  }

  const now = new Date();
  if (session.status !== CheckoutStatus.PENDING_OTP || session.expiresAt <= now) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Checkout session has expired. Please start checkout again.",
    );
  }

  const items = [...(session.itemsSnapshot as unknown as SnapshotItem[])].sort(
    (a, b) => a.variantId.localeCompare(b.variantId),
  );
  const totalSessionQty = items.reduce((sum, item) => sum + item.quantity, 0);
  if (totalSessionQty > liveSettings.maxOrderQuantity) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      `Maximum ${liveSettings.maxOrderQuantity} total unit(s) allowed per order.`,
    );
  }
  if (
    session.paymentMethod === PaymentMethod.COD &&
    liveSettings.maxCodOrderAmount !== null &&
    liveSettings.maxCodOrderAmount.gt(0) &&
    session.totalAmount.gt(liveSettings.maxCodOrderAmount)
  ) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      `Cash on Delivery is capped at ৳${liveSettings.maxCodOrderAmount.toFixed(0)} per order.`,
    );
  }

  const otpDestination =
    session.otpChannel === OtpChannel.SMS
      ? session.customerPhone
      : session.customerEmail;

  const txResult = await prisma.$transaction(async (tx) => {
    const otpResult = await verifyAndConsumeOtpInTx(tx, {
      challengeId: input.challengeId,
      destination: otpDestination,
      userId: session.userId,
      purpose: OtpPurpose.CHECKOUT_VERIFICATION,
      channel: session.otpChannel,
      otp: input.otp,
      contextId: session.id,
    });

    if (otpResult.status !== "VERIFIED") {
      return otpResult;
    }

    const sessionClaim = await tx.checkoutSession.updateMany({
      where: {
        id: session.id,
        status: CheckoutStatus.PENDING_OTP,
        expiresAt: { gt: now },
      },
      data: {
        status: CheckoutStatus.COMPLETED,
        completedAt: now,
      },
    });

    if (sessionClaim.count !== 1) {
      throw new ApiError(
        HTTP_STATUS.CONFLICT,
        "Checkout session was already completed or expired.",
      );
    }

    const orderId = randomUUID();
    const orderNumber = generateOrderNumber();

    // Re-read authoritative variant prices & reserve stock atomically inside the transaction
    const variantIds = items.map((i) => i.variantId);
    const [liveVariants, flashMap] = await Promise.all([
      tx.productVariant.findMany({
        where: { id: { in: variantIds } },
        select: {
          id: true,
          productId: true,
          name: true,
          sku: true,
          price: true,
          costPrice: true,
          isActive: true,
          product: {
            select: { name: true, status: true },
          },
        },
      }),
      getActiveFlashSaleMap(variantIds, tx),
    ]);
    const liveMap = new Map(liveVariants.map((v) => [v.id, v]));

    let recalculatedSubtotal = new Prisma.Decimal(0);
    const productSalesIncrements = new Map<string, number>();
    const txBundleLines: Array<{
      variantId: string;
      quantity: number;
      unitPrice: Prisma.Decimal;
    }> = [];
    const orderItemsData: Array<{
      variantId: string;
      flashSaleId: string | null;
      productName: string;
      variantName: string;
      sku: string;
      unitPrice: Prisma.Decimal;
      costPrice: Prisma.Decimal | null;
      quantity: number;
      lineTotal: Prisma.Decimal;
    }> = [];

    for (const item of items) {
      const liveVariant = liveMap.get(item.variantId);
      if (
        !liveVariant ||
        !liveVariant.isActive ||
        liveVariant.product.status !== ProductStatus.ACTIVE
      ) {
        throw new ApiError(
          HTTP_STATUS.CONFLICT,
          `${item.productName} (${item.variantName}) is no longer available.`,
        );
      }

      await reserveStockInTx(tx, {
        variantId: liveVariant.id,
        quantity: item.quantity,
        referenceType: "ORDER",
        referenceId: orderId,
        performedById: session.userId,
      });

      const flash = flashMap.get(liveVariant.id);
      let appliedFlashSaleId: string | null = null;
      let effectiveUnitPrice = liveVariant.price;

      if (flash) {
        if (
          flash.maxQtyPerOrder !== null &&
          item.quantity > flash.maxQtyPerOrder
        ) {
          throw new ApiError(
            HTTP_STATUS.CONFLICT,
            `Flash deal limit exceeded for ${liveVariant.product.name}.`,
          );
        }

        if (flash.remainingCap !== null) {
          const flashItemRow = await tx.flashSaleItem.findUnique({
            where: { id: flash.flashSaleItemId },
            select: { stockCap: true },
          });
          if (flashItemRow?.stockCap !== null && flashItemRow) {
            const claimed = await tx.flashSaleItem.updateMany({
              where: {
                id: flash.flashSaleItemId,
                soldCount: { lte: flashItemRow.stockCap - item.quantity },
              },
              data: { soldCount: { increment: item.quantity } },
            });
            if (claimed.count !== 1) {
              throw new ApiError(
                HTTP_STATUS.CONFLICT,
                `Flash deal allocation ran out for ${liveVariant.product.name}. Please start checkout again.`,
              );
            }
          }
        } else {
          await tx.flashSaleItem.update({
            where: { id: flash.flashSaleItemId },
            data: { soldCount: { increment: item.quantity } },
          });
        }

        effectiveUnitPrice = flash.salePrice;
        appliedFlashSaleId = flash.flashSaleId;
      }

      const lineTotal = effectiveUnitPrice.mul(item.quantity);
      recalculatedSubtotal = recalculatedSubtotal.add(lineTotal);
      productSalesIncrements.set(
        liveVariant.productId,
        (productSalesIncrements.get(liveVariant.productId) ?? 0) +
          item.quantity,
      );
      txBundleLines.push({
        variantId: liveVariant.id,
        quantity: item.quantity,
        unitPrice: effectiveUnitPrice,
      });

      orderItemsData.push({
        variantId: liveVariant.id,
        flashSaleId: appliedFlashSaleId,
        productName: liveVariant.product.name,
        variantName: liveVariant.name,
        sku: liveVariant.sku,
        unitPrice: effectiveUnitPrice,
        costPrice: liveVariant.costPrice,
        quantity: item.quantity,
        lineTotal,
      });
    }

    let appliedCouponId: string | null = null;
    let appliedCouponCode: string | null = null;
    let couponDiscount = new Prisma.Decimal(0);

    let appliedOfferId: string | null = null;
    let appliedOfferTitle: string | null = null;
    let offerDiscount = new Prisma.Decimal(0);
    let freeDeliveryApplied = false;

    if (session.offerId) {
      const consumedOffer = await consumeOfferInTx(tx, {
        offerId: session.offerId,
        userId: session.userId,
        customerEmail: session.customerEmail,
        customerPhone: session.customerPhone,
        subtotal: recalculatedSubtotal,
      });
      if (consumedOffer.applied) {
        appliedOfferId = consumedOffer.offerId;
        appliedOfferTitle = consumedOffer.offerTitle;
        offerDiscount = consumedOffer.discountAmount;
        freeDeliveryApplied = consumedOffer.freeDelivery;
      }
    } else if (session.couponId) {
      const consumed = await consumeCouponInTx(tx, {
        couponId: session.couponId,
        userId: session.userId,
        customerEmail: session.customerEmail,
        customerPhone: session.customerPhone,
        subtotal: recalculatedSubtotal,
      });
      appliedCouponId = consumed.couponId;
      appliedCouponCode = consumed.couponCode;
      couponDiscount = consumed.discountAmount;
    }

    const txBundleEval = session.bundleId
      ? await evaluateBundlesForItems(txBundleLines, tx)
      : { appliedBundle: null, upsellSuggestions: [] };
    const appliedBundleId = txBundleEval.appliedBundle?.bundleId ?? null;
    const appliedBundleName = txBundleEval.appliedBundle?.bundleName ?? null;
    const bundleDiscount =
      txBundleEval.appliedBundle?.discountAmount ?? new Prisma.Decimal(0);

    const freeThreshold = liveSettings.freeDeliveryThreshold;
    if (
      freeThreshold !== null &&
      freeThreshold.gt(0) &&
      recalculatedSubtotal.gte(freeThreshold)
    ) {
      freeDeliveryApplied = true;
    }

    const baseDelivery =
      session.deliveryZone === "INSIDE_DHAKA"
        ? liveSettings.insideDhakaDeliveryCharge
        : liveSettings.outsideDhakaDeliveryCharge;
    const effectiveDeliveryCharge = freeDeliveryApplied
      ? new Prisma.Decimal(0)
      : session.deliveryCharge.lte(baseDelivery)
        ? session.deliveryCharge
        : baseDelivery;
    const promoDiscount = appliedOfferId ? offerDiscount : couponDiscount;
    const discountAmount = Prisma.Decimal.min(
      recalculatedSubtotal,
      bundleDiscount.add(promoDiscount),
    ).toDecimalPlaces(2);

    const totalAmount = recalculatedSubtotal
      .add(effectiveDeliveryCharge)
      .sub(discountAmount);

    if (totalAmount.gt(session.totalAmount)) {
      throw new ApiError(
        HTTP_STATUS.CONFLICT,
        "Order pricing or promotion eligibility changed during checkout. Please review and try again.",
      );
    }

    // Increment best-seller sales counter for each product ordered
    for (const [productId, soldQty] of productSalesIncrements.entries()) {
      await tx.product.update({
        where: { id: productId },
        data: { salesCount: { increment: soldQty } },
      });
    }

    // Manual payment submissions start as PENDING (awaiting staff verification), never PAID.
    const initialPaymentStatus =
      session.customerTxRef || session.paymentProofUrl
        ? PaymentStatus.PENDING
        : PaymentStatus.UNPAID;

    const order = await tx.order.create({
      data: {
        id: orderId,
        orderNumber,
        userId: session.userId,
        checkoutSessionId: session.id,
        couponId: appliedCouponId,
        couponCode: appliedCouponCode,
        offerId: appliedOfferId,
        offerTitle: appliedOfferTitle,
        bundleId: appliedBundleId,
        bundleName: appliedBundleName,
        freeDeliveryApplied,
        utmSource: session.utmSource,
        utmMedium: session.utmMedium,
        utmCampaign: session.utmCampaign,
        referrerUrl: session.referrerUrl,
        status: OrderStatus.PENDING,
        deliveryZone: session.deliveryZone,
        customerName: session.customerName,
        customerEmail: session.customerEmail,
        customerPhone: session.customerPhone,
        shippingAddress: session.shippingAddress as Prisma.InputJsonValue,
        subtotalAmount: recalculatedSubtotal,
        deliveryCharge: effectiveDeliveryCharge,
        discountAmount,
        totalAmount,
        currency: "BDT",
        customerNote: session.customerNote,
        items: {
          create: orderItemsData,
        },
        statusHistory: {
          create: {
            fromStatus: null,
            toStatus: OrderStatus.PENDING,
            note: "Order placed and verified via OTP.",
            changedById: session.userId,
          },
        },
        payment: {
          create: {
            method: session.paymentMethod,
            status: initialPaymentStatus,
            amount: totalAmount,
            currency: "BDT",
            customerTransactionRef: session.customerTxRef,
            screenshotUrl: session.paymentProofUrl,
          },
        },
      },
      select: {
        id: true,
        orderNumber: true,
        status: true,
        deliveryZone: true,
        customerName: true,
        customerEmail: true,
        customerPhone: true,
        shippingAddress: true,
        subtotalAmount: true,
        deliveryCharge: true,
        discountAmount: true,
        couponCode: true,
        offerTitle: true,
        freeDeliveryApplied: true,
        totalAmount: true,
        currency: true,
        customerNote: true,
        createdAt: true,
        items: {
          select: {
            id: true,
            variantId: true,
            productName: true,
            variantName: true,
            sku: true,
            unitPrice: true,
            quantity: true,
            lineTotal: true,
          },
        },
        payment: {
          select: {
            id: true,
            method: true,
            status: true,
            amount: true,
            currency: true,
            customerTransactionRef: true,
            screenshotUrl: true,
          },
        },
        statusHistory: {
          select: {
            fromStatus: true,
            toStatus: true,
            note: true,
            createdAt: true,
          },
          orderBy: { createdAt: "asc" },
        },
      },
    });

    if (session.cartId) {
      await tx.cartItem.deleteMany({
        where: { cartId: session.cartId },
      });
    }

    // Activate guest account upon checkout OTP verification, binding verified phone
    // safely if unclaimed, while setting emailVerifiedAt ONLY when OTP was EMAIL.
    const existingPhoneOwner = await tx.user.findFirst({
      where: {
        phone: session.customerPhone,
        id: { not: session.userId },
      },
      select: { id: true },
    });

    await tx.user.updateMany({
      where: {
        id: session.userId,
        status: UserStatus.PENDING_VERIFICATION,
        emailVerifiedAt: null,
      },
      data: {
        status: UserStatus.ACTIVE,
        ...(existingPhoneOwner ? {} : { phone: session.customerPhone }),
        ...(session.otpChannel === OtpChannel.EMAIL
          ? { emailVerifiedAt: now }
          : {}),
      },
    });

    return {
      status: "SUCCESS" as const,
      order: {
        ...order,
        subtotalAmount: order.subtotalAmount.toFixed(2),
        deliveryCharge: order.deliveryCharge.toFixed(2),
        discountAmount: order.discountAmount.toFixed(2),
        totalAmount: order.totalAmount.toFixed(2),
        items: order.items.map((item) => ({
          ...item,
          unitPrice: item.unitPrice.toFixed(2),
          lineTotal: item.lineTotal.toFixed(2),
        })),
        payment: order.payment
          ? {
              ...order.payment,
              amount: order.payment.amount.toFixed(2),
            }
          : null,
      },
    };
  });

  if (txResult.status !== "SUCCESS") {
    return throwOtpVerificationError(txResult.status);
  }

  void sendOrderConfirmationEmail(txResult.order.customerEmail, {
    orderNumber: txResult.order.orderNumber,
    customerName: txResult.order.customerName,
    customerPhone: txResult.order.customerPhone,
    deliveryZone: txResult.order.deliveryZone,
    subtotalAmount: txResult.order.subtotalAmount,
    deliveryCharge: txResult.order.deliveryCharge,
    discountAmount: txResult.order.discountAmount,
    couponCode: txResult.order.couponCode,
    offerTitle: txResult.order.offerTitle,
    totalAmount: txResult.order.totalAmount,
    currency: txResult.order.currency,
    payment: txResult.order.payment,
    shippingAddress: txResult.order.shippingAddress as {
      street?: string;
      area?: string | null;
      upazila?: string | null;
      district?: string;
      division?: string;
    },
    items: txResult.order.items,
  });

  const needsBkashPayment =
    txResult.order.payment?.method === PaymentMethod.BKASH ||
    (txResult.order.payment?.method === PaymentMethod.COD &&
      liveSettings.requireAdvanceDeliveryCharge &&
      isBkashGatewayConfigured() &&
      Number(txResult.order.deliveryCharge) > 0);

  if (!needsBkashPayment) {
    void sendOrderConfirmedSms({
      to: txResult.order.customerPhone,
      orderNumber: txResult.order.orderNumber,
      totalAmount: txResult.order.totalAmount,
    });
  }

  publishRealtimeNotification({
    id: `order_${txResult.order.id}`,
    type: "NEW_ORDER",
    severity: "success",
    title: `New Order ${txResult.order.orderNumber}`,
    message: `${txResult.order.customerName} placed a ৳${Number(txResult.order.totalAmount).toLocaleString()} ${txResult.order.payment?.method ?? "COD"} order.`,
    href: `/admin/orders/${txResult.order.id}`,
  });

  const bkashPayToken = needsBkashPayment
    ? signBkashOrderToken({
        orderId: txResult.order.id,
        orderNumber: txResult.order.orderNumber,
        chargeType:
          txResult.order.payment?.method === PaymentMethod.COD
            ? "DELIVERY_CHARGE"
            : "FULL_ORDER",
      })
    : null;

  return {
    ...txResult.order,
    ...(bkashPayToken ? { bkashPayToken } : {}),
  };
};
