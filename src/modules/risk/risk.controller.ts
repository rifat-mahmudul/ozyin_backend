import { RequestHandler } from "express";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import {
  extractActorFromRequest,
  extractIpFromRequest,
} from "../audit-logs/audit-log.service.js";
import {
  deleteBlockedPhoneAdmin,
  listBlockedPhonesAdmin,
  upsertBlockedPhoneAdmin,
} from "./risk.service.js";
import {
  ListBlockedPhonesQuery,
  UpsertBlockedPhoneInput,
} from "./risk.validation.js";

export const listBlockedPhonesController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { query } = res.locals.validated as {
      query: ListBlockedPhonesQuery;
    };
    const result = await listBlockedPhonesAdmin(query);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Blocked phone records retrieved successfully.",
      data: { blockedPhones: result.items },
      meta: result.meta,
    });
  },
);

export const upsertBlockedPhoneController: RequestHandler = catchAsync(
  async (req, res) => {
    const { body } = res.locals.validated as { body: UpsertBlockedPhoneInput };
    const record = await upsertBlockedPhoneAdmin(
      body,
      extractActorFromRequest(req),
      extractIpFromRequest(req),
    );

    sendResponse(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: "Phone risk rule saved successfully.",
      data: { blockedPhone: record },
    });
  },
);

export const deleteBlockedPhoneController: RequestHandler = catchAsync(
  async (req, res) => {
    const { params } = res.locals.validated as { params: { id: string } };
    await deleteBlockedPhoneAdmin(
      params.id,
      extractActorFromRequest(req),
      extractIpFromRequest(req),
    );

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Phone removed from blocklist successfully.",
    });
  },
);
