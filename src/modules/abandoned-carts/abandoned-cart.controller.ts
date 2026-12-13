import { RequestHandler } from "express";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import {
  extractActorFromRequest,
  extractIpFromRequest,
} from "../audit-logs/audit-log.service.js";
import {
  listAbandonedCartsAdmin,
  sendRecoveryReminderAdmin,
  sendWhatsAppRecoveryAdmin,
} from "./abandoned-cart.service.js";
import {
  ListAbandonedCartsQuery,
  SendRecoveryReminderInput,
} from "./abandoned-cart.validation.js";

export const listAbandonedCartsController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { query } = res.locals.validated as {
      query: ListAbandonedCartsQuery;
    };
    const result = await listAbandonedCartsAdmin(query);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Abandoned carts retrieved successfully.",
      data: {
        abandonedCarts: result.items,
        summary: result.summary,
      },
      meta: result.meta,
    });
  },
);

export const sendRecoveryReminderController: RequestHandler = catchAsync(
  async (req, res) => {
    const { params, body } = res.locals.validated as {
      params: { source: "CHECKOUT" | "CART"; id: string };
      body: SendRecoveryReminderInput;
    };

    const result = await sendRecoveryReminderAdmin(
      params.source,
      params.id,
      body,
      extractActorFromRequest(req),
      extractIpFromRequest(req),
    );

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Recovery reminder email sent successfully.",
      data: { reminder: result },
    });
  },
);

export const sendWhatsAppRecoveryController: RequestHandler = catchAsync(
  async (req, res) => {
    const { params, body } = res.locals.validated as {
      params: { source: "CHECKOUT" | "CART"; id: string };
      body: SendRecoveryReminderInput;
    };

    const result = await sendWhatsAppRecoveryAdmin(
      params.source,
      params.id,
      body,
      extractActorFromRequest(req),
      extractIpFromRequest(req),
    );

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "WhatsApp recovery message prepared successfully.",
      data: { whatsapp: result },
    });
  },
);
