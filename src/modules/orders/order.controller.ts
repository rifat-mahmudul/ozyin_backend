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
  bulkUpdateOrderStatusAdmin,
  createManualOrderAdmin,
  exportAdminOrdersCsv,
  getAdminOrder,
  getCustomerOrder,
  listAdminOrders,
  listCustomerOrders,
  updateOrderNoteAdmin,
  updateOrderStatusAdmin,
} from "./order.service.js";
import {
  BulkUpdateOrderStatusInput,
  CreateAdminOrderInput,
  ListAdminOrdersQuery,
  ListMyOrdersQuery,
  UpdateOrderStatusInput,
} from "./order.validation.js";

export const listMyOrdersController: RequestHandler = catchAsync(
  async (req, res) => {
    if (!req.user) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required.");
    }

    const { query } = res.locals.validated as { query: ListMyOrdersQuery };
    const result = await listCustomerOrders(req.user.id, query);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Orders retrieved successfully.",
      data: { orders: result.items },
      meta: result.meta,
    });
  },
);

export const getMyOrderController: RequestHandler = catchAsync(
  async (req, res) => {
    if (!req.user) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required.");
    }

    const { params } = res.locals.validated as {
      params: { identifier: string };
    };
    const order = await getCustomerOrder(req.user.id, params.identifier);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Order retrieved successfully.",
      data: { order },
    });
  },
);

export const createAdminOrderController: RequestHandler = catchAsync(
  async (req, res) => {
    if (!req.user) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required.");
    }

    const { body } = res.locals.validated as { body: CreateAdminOrderInput };
    const order = await createManualOrderAdmin(body, {
      id: req.user.id,
      email: req.user.email,
      role: req.user.role,
    });

    sendResponse(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: "Manual order created successfully.",
      data: { order },
    });
  },
);

export const exportAdminOrdersController: RequestHandler = catchAsync(
  async (req, res) => {
    const { query } = res.locals.validated as { query: ListAdminOrdersQuery };
    const csv = await exportAdminOrdersCsv(query);
    const stamp = new Date().toISOString().slice(0, 10);

    await recordAuditLog({
      actor: extractActorFromRequest(req),
      action: "ORDER_CSV_EXPORTED",
      entityType: "ORDER",
      summary: `Exported orders CSV (${query.status ?? "ALL"})`,
      ipAddress: extractIpFromRequest(req),
    }).catch(() => undefined);

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="OZYIN-orders-${stamp}.csv"`,
    );
    res.status(HTTP_STATUS.OK).send(csv);
  },
);

export const listAdminOrdersController: RequestHandler = catchAsync(
  async (req, res) => {
    if (!req.user) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required.");
    }

    const { query } = res.locals.validated as { query: ListAdminOrdersQuery };
    const result = await listAdminOrders(query, req.user.role);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Orders retrieved successfully.",
      data: { orders: result.items },
      meta: result.meta,
    });
  },
);

export const getAdminOrderController: RequestHandler = catchAsync(
  async (req, res) => {
    if (!req.user) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required.");
    }

    const { params } = res.locals.validated as {
      params: { identifier: string };
    };
    const order = await getAdminOrder(params.identifier, req.user.role);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Order retrieved successfully.",
      data: { order },
    });
  },
);

export const updateOrderStatusController: RequestHandler = catchAsync(
  async (req, res) => {
    if (!req.user) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required.");
    }

    const { params, body } = res.locals.validated as {
      params: { identifier: string };
      body: UpdateOrderStatusInput;
    };

    const order = await updateOrderStatusAdmin(params.identifier, body, {
      id: req.user.id,
      email: req.user.email,
      role: req.user.role,
    });

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Order status updated successfully.",
      data: { order },
    });
  },
);

export const updateOrderNoteController: RequestHandler = catchAsync(
  async (req, res) => {
    if (!req.user) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required.");
    }

    const { params, body } = res.locals.validated as {
      params: { identifier: string };
      body: { internalNote: string | null };
    };

    const order = await updateOrderNoteAdmin(
      params.identifier,
      body.internalNote,
      {
        id: req.user.id,
        email: req.user.email,
        role: req.user.role,
      },
    );

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Order note updated successfully.",
      data: { order },
    });
  },
);

export const bulkUpdateOrderStatusController: RequestHandler = catchAsync(
  async (req, res) => {
    if (!req.user) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required.");
    }

    const { body } = res.locals.validated as {
      body: BulkUpdateOrderStatusInput;
    };

    const result = await bulkUpdateOrderStatusAdmin(body, {
      id: req.user.id,
      email: req.user.email,
      role: req.user.role,
    });

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: `Updated ${result.updatedCount} order(s) to ${body.status}.`,
      data: result,
    });
  },
);
