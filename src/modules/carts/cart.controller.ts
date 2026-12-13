import { Request, RequestHandler, Response } from "express";
import { env } from "../../config/env.config.js";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { ApiError } from "../../utils/ApiError.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { UUID_REGEX } from "../../utils/slug.js";
import { sendResponse } from "../../utils/sendResponse.js";
import {
  addItemToCart,
  CART_TOKEN_COOKIE,
  CART_TOKEN_HEADER,
  CartIdentity,
  clearCart,
  getCart,
  mergeGuestCartIntoUser,
  updateCartItemQuantity,
} from "./cart.service.js";
import { AddCartItemInput, UpdateCartItemInput } from "./cart.validation.js";

const extractCartIdentity = (req: Request): CartIdentity => {
  if (req.user) {
    return { userId: req.user.id };
  }

  const headerToken = req.get(CART_TOKEN_HEADER)?.trim();
  const cookieToken = req.cookies?.[CART_TOKEN_COOKIE] as string | undefined;
  const candidate = headerToken || cookieToken;

  return {
    guestToken: candidate && UUID_REGEX.test(candidate) ? candidate : undefined,
  };
};

const setGuestCartCookie = (res: Response, token: string): void => {
  res.cookie(CART_TOKEN_COOKIE, token, {
    httpOnly: true,
    secure: env.NODE_ENV === "production" || env.COOKIE_SAMESITE === "none",
    sameSite: env.COOKIE_SAMESITE,
    ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
    path: "/",
    maxAge: 30 * 24 * 60 * 60 * 1000,
  });
};

export const getCartController: RequestHandler = catchAsync(
  async (req, res) => {
    const cart = await getCart(extractCartIdentity(req));
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Cart retrieved successfully.",
      data: { cart },
    });
  },
);

export const addCartItemController: RequestHandler = catchAsync(
  async (req, res) => {
    const { body } = res.locals.validated as { body: AddCartItemInput };
    const result = await addItemToCart(extractCartIdentity(req), body);

    if (result.guestToken) {
      setGuestCartCookie(res, result.guestToken);
    }

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Item added to cart.",
      data: { cart: result.cart },
    });
  },
);

export const updateCartItemController: RequestHandler = catchAsync(
  async (req, res) => {
    const { params, body } = res.locals.validated as {
      params: { variantId: string };
      body: UpdateCartItemInput;
    };

    const cart = await updateCartItemQuantity(
      extractCartIdentity(req),
      params.variantId,
      body.quantity,
    );

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Cart updated successfully.",
      data: { cart },
    });
  },
);

export const removeCartItemController: RequestHandler = catchAsync(
  async (req, res) => {
    const { params } = res.locals.validated as {
      params: { variantId: string };
    };

    const cart = await updateCartItemQuantity(
      extractCartIdentity(req),
      params.variantId,
      0,
    );

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Item removed from cart.",
      data: { cart },
    });
  },
);

export const clearCartController: RequestHandler = catchAsync(
  async (req, res) => {
    const cart = await clearCart(extractCartIdentity(req));

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Cart cleared successfully.",
      data: { cart },
    });
  },
);

export const mergeCartController: RequestHandler = catchAsync(
  async (req, res) => {
    if (!req.user) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required.");
    }

    const { body } = (res.locals.validated ?? {}) as {
      body?: { guestToken?: string };
    };
    const guestToken =
      body?.guestToken ||
      req.get(CART_TOKEN_HEADER)?.trim() ||
      (req.cookies?.[CART_TOKEN_COOKIE] as string | undefined);

    const cart = await mergeGuestCartIntoUser(req.user.id, guestToken);

    res.clearCookie(CART_TOKEN_COOKIE, {
      httpOnly: true,
      secure: env.NODE_ENV === "production" || env.COOKIE_SAMESITE === "none",
      sameSite: env.COOKIE_SAMESITE,
      ...(env.COOKIE_DOMAIN ? { domain: env.COOKIE_DOMAIN } : {}),
      path: "/",
    });

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Cart merged successfully.",
      data: { cart },
    });
  },
);
