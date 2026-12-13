import { RequestHandler } from "express";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import {
  createFlashSaleAdmin,
  deleteFlashSaleAdmin,
  listActiveFlashSalesPublic,
  listFlashSalesAdmin,
  updateFlashSaleAdmin,
} from "./flash-sale.service.js";
import {
  CreateFlashSaleInput,
  ListFlashSalesQuery,
  UpdateFlashSaleInput,
} from "./flash-sale.validation.js";

export const listActiveFlashSalesController: RequestHandler = catchAsync(
  async (_req, res) => {
    const flashSales = await listActiveFlashSalesPublic();
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Active flash sales retrieved successfully.",
      data: { flashSales },
    });
  },
);

export const listFlashSalesAdminController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { query } = res.locals.validated as { query: ListFlashSalesQuery };
    const result = await listFlashSalesAdmin(query);
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Flash sales retrieved successfully.",
      data: { flashSales: result.items },
      meta: result.meta,
    });
  },
);

export const createFlashSaleController: RequestHandler = catchAsync(
  async (req, res) => {
    const { body } = res.locals.validated as { body: CreateFlashSaleInput };
    const flashSale = await createFlashSaleAdmin(body, req.user ?? null, req.ip);
    sendResponse(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: "Flash sale created successfully.",
      data: { flashSale },
    });
  },
);

export const updateFlashSaleController: RequestHandler = catchAsync(
  async (req, res) => {
    const { params, body } = res.locals.validated as {
      params: { id: string };
      body: UpdateFlashSaleInput;
    };
    const flashSale = await updateFlashSaleAdmin(
      params.id,
      body,
      req.user ?? null,
      req.ip,
    );
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Flash sale updated successfully.",
      data: { flashSale },
    });
  },
);

export const deleteFlashSaleController: RequestHandler = catchAsync(
  async (req, res) => {
    const { params } = res.locals.validated as { params: { id: string } };
    const result = await deleteFlashSaleAdmin(
      params.id,
      req.user ?? null,
      req.ip,
    );
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Flash sale deleted successfully.",
      data: result,
    });
  },
);
