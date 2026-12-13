import { RequestHandler } from "express";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { ApiError } from "../../utils/ApiError.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import {
  extractActorFromRequest,
  extractIpFromRequest,
  recordAuditLog,
} from "../audit-logs/audit-log.service.js";
import {
  cancelOrFailBkashPayment,
  createBkashPaymentForOrder,
  executeBkashPayment,
  queryAndSyncBkashPaymentAdmin,
} from "./bkash.service.js";
import {
  getPaymentAdmin,
  listPaymentsAdmin,
  verifyPaymentAdmin,
} from "./payment.service.js";
import {
  CancelBkashPaymentInput,
  CreateBkashPaymentInput,
  ExecuteBkashPaymentInput,
  ListPaymentsQuery,
  VerifyPaymentInput,
} from "./payment.validation.js";

export const listPaymentsController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { query } = res.locals.validated as { query: ListPaymentsQuery };
    const result = await listPaymentsAdmin(query);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Payments retrieved successfully.",
      data: { payments: result.items },
      meta: result.meta,
    });
  },
);

export const getPaymentController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { params } = res.locals.validated as { params: { id: string } };
    const payment = await getPaymentAdmin(params.id);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Payment retrieved successfully.",
      data: { payment },
    });
  },
);

export const verifyPaymentController: RequestHandler = catchAsync(
  async (req, res) => {
    if (!req.user) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required.");
    }

    const { params, body } = res.locals.validated as {
      params: { id: string };
      body: VerifyPaymentInput;
    };

    const payment = await verifyPaymentAdmin(params.id, body, {
      id: req.user.id,
      role: req.user.role,
    });

    await recordAuditLog({
      actor: extractActorFromRequest(req),
      action: "PAYMENT_VERIFIED",
      entityType: "Payment",
      entityId: payment.id,
      summary: `Marked payment ${payment.id} as ${payment.status}`,
      metadata: { status: payment.status, orderId: payment.orderId },
      ipAddress: extractIpFromRequest(req),
    });

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Payment status updated successfully.",
      data: { payment },
    });
  },
);

export const createBkashPaymentController: RequestHandler = catchAsync(
  async (req, res) => {
    const { body } = res.locals.validated as { body: CreateBkashPaymentInput };
    const result = await createBkashPaymentForOrder({
      orderNumber: body.orderNumber,
      token: body.token,
      userId: req.user?.id,
    });

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "bKash payment session created.",
      data: result,
    });
  },
);

export const executeBkashPaymentController: RequestHandler = catchAsync(
  async (req, res) => {
    const { body } = res.locals.validated as {
      body: ExecuteBkashPaymentInput;
    };
    const result = await executeBkashPayment({
      paymentID: body.paymentID,
      orderNumber: body.orderNumber,
      token: body.token,
      userId: req.user?.id,
    });

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "bKash payment verified successfully.",
      data: result,
    });
  },
);

export const cancelBkashPaymentController: RequestHandler = catchAsync(
  async (req, res) => {
    const { body } = res.locals.validated as { body: CancelBkashPaymentInput };
    const result = await cancelOrFailBkashPayment({
      paymentID: body.paymentID,
      orderNumber: body.orderNumber,
      status: body.status,
      token: body.token,
      userId: req.user?.id,
    });

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Payment cancellation recorded.",
      data: result,
    });
  },
);

export const queryBkashPaymentAdminController: RequestHandler = catchAsync(
  async (req, res) => {
    if (!req.user) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required.");
    }
    const { params } = res.locals.validated as { params: { id: string } };
    const result = await queryAndSyncBkashPaymentAdmin(params.id, {
      id: req.user.id,
      email: req.user.email,
      role: req.user.role,
    });

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: result.synced
        ? "bKash payment verified and synced."
        : "bKash gateway status retrieved.",
      data: result,
    });
  },
);
