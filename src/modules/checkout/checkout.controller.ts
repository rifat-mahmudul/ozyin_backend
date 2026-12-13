import { RequestHandler } from "express";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { CART_TOKEN_COOKIE, CART_TOKEN_HEADER } from "../carts/cart.service.js";
import {
  confirmCheckoutOrder,
  initiateCheckout,
  resendCheckoutOtp,
} from "./checkout.service.js";
import {
  ConfirmCheckoutInput,
  InitiateCheckoutInput,
} from "./checkout.validation.js";

export const initiateCheckoutController: RequestHandler = catchAsync(
  async (req, res) => {
    const { body } = res.locals.validated as { body: InitiateCheckoutInput };
    const guestCartToken =
      req.get(CART_TOKEN_HEADER)?.trim() ||
      (req.cookies?.[CART_TOKEN_COOKIE] as string | undefined);

    const clientIp = req.ip?.replace(/^::ffff:/, "") || undefined;
    const result = await initiateCheckout(body, {
      userId: req.user?.id,
      guestCartToken,
      clientIp,
    });

    const destinationLabel =
      result.verification.channel === "SMS"
        ? "phone number via SMS"
        : "email";

    sendResponse(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: `Checkout initiated. Please verify the OTP sent to your ${destinationLabel} to confirm your order.`,
      data: result,
    });
  },
);

export const resendCheckoutOtpController: RequestHandler = catchAsync(
  async (req, res) => {
    const { params } = res.locals.validated as {
      params: { sessionId: string };
    };

    const clientIp = req.ip?.replace(/^::ffff:/, "") || undefined;
    const result = await resendCheckoutOtp(
      params.sessionId,
      req.user?.id,
      clientIp,
    );

    const destinationLabel =
      result.verification.channel === "SMS"
        ? "phone number via SMS"
        : "email";

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: `A new verification code has been sent to your ${destinationLabel}.`,
      data: result,
    });
  },
);

export const confirmCheckoutController: RequestHandler = catchAsync(
  async (req, res) => {
    const { params, body } = res.locals.validated as {
      params: { sessionId: string };
      body: ConfirmCheckoutInput;
    };

    const order = await confirmCheckoutOrder(
      params.sessionId,
      body,
      req.user?.id,
    );

    sendResponse(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: "Order confirmed and placed successfully.",
      data: { order },
    });
  },
);
