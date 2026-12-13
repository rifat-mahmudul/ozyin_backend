import { RequestHandler } from "express";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { Prisma } from "../../generated/prisma/client.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import {
  createCouponAdmin,
  deleteCouponAdmin,
  getCouponAdmin,
  listCouponsAdmin,
  updateCouponAdmin,
  validateCouponForCheckout,
} from "./coupon.service.js";
import {
  CreateCouponInput,
  ListCouponsQuery,
  UpdateCouponInput,
} from "./coupon.validation.js";

export const validateCouponController: RequestHandler = catchAsync(
  async (req, res) => {
    const { body } = res.locals.validated as {
      body: { code: string; subtotal: number };
    };

    const result = await validateCouponForCheckout({
      code: body.code,
      subtotal: new Prisma.Decimal(body.subtotal.toFixed(2)),
      userId: req.user?.id,
    });

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Promo code is valid.",
      data: {
        coupon: {
          id: result.coupon.id,
          code: result.coupon.code,
          discountType: result.coupon.discountType,
          discountValue: result.coupon.discountValue,
          maxDiscountAmount: result.coupon.maxDiscountAmount,
        },
        discountAmount: result.discountAmount.toFixed(2),
      },
    });
  },
);

export const listCouponsController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { query } = res.locals.validated as { query: ListCouponsQuery };
    const result = await listCouponsAdmin(query);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Coupons retrieved successfully.",
      data: { coupons: result.items },
      meta: result.meta,
    });
  },
);

export const getCouponController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { params } = res.locals.validated as { params: { id: string } };
    const coupon = await getCouponAdmin(params.id);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Coupon retrieved successfully.",
      data: { coupon },
    });
  },
);

export const createCouponController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { body } = res.locals.validated as { body: CreateCouponInput };
    const coupon = await createCouponAdmin(body);

    sendResponse(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: "Coupon created successfully.",
      data: { coupon },
    });
  },
);

export const updateCouponController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { params, body } = res.locals.validated as {
      params: { id: string };
      body: UpdateCouponInput;
    };
    const coupon = await updateCouponAdmin(params.id, body);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Coupon updated successfully.",
      data: { coupon },
    });
  },
);

export const deleteCouponController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { params } = res.locals.validated as { params: { id: string } };
    await deleteCouponAdmin(params.id);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Coupon deleted successfully.",
    });
  },
);
