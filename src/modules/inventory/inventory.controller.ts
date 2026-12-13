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
  adjustVariantInventory,
  getInventoryAlerts,
  listInventory,
  listInventoryMovements,
  updateInventorySettings,
} from "./inventory.service.js";
import {
  AdjustInventoryInput,
  ListInventoryQuery,
  ListMovementsQuery,
  UpdateInventorySettingsInput,
} from "./inventory.validation.js";

export const listInventoryController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { query } = res.locals.validated as { query: ListInventoryQuery };
    const result = await listInventory(query);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Inventory retrieved successfully.",
      data: { inventories: result.items },
      meta: result.meta,
    });
  },
);

export const getInventoryAlertsController: RequestHandler = catchAsync(
  async (_req, res) => {
    const alerts = await getInventoryAlerts();

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Inventory alerts retrieved successfully.",
      data: alerts,
    });
  },
);

export const listInventoryMovementsController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { query } = res.locals.validated as { query: ListMovementsQuery };
    const result = await listInventoryMovements(query);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Inventory movements retrieved successfully.",
      data: { movements: result.items },
      meta: result.meta,
    });
  },
);

export const listVariantMovementsController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { params, query } = res.locals.validated as {
      params: { variantId: string };
      query: ListMovementsQuery;
    };

    const result = await listInventoryMovements({
      ...query,
      variantId: params.variantId,
    });

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Variant inventory movements retrieved successfully.",
      data: { movements: result.items },
      meta: result.meta,
    });
  },
);

export const adjustInventoryController: RequestHandler = catchAsync(
  async (req, res) => {
    if (!req.user) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required.");
    }

    const { params, body } = res.locals.validated as {
      params: { variantId: string };
      body: AdjustInventoryInput;
    };

    const result = await adjustVariantInventory(
      params.variantId,
      body,
      req.user.id,
    );

    await recordAuditLog({
      actor: extractActorFromRequest(req),
      action: "INVENTORY_ADJUSTED",
      entityType: "Inventory",
      entityId: params.variantId,
      summary: `Adjusted inventory for variant ${params.variantId} (delta: ${body.quantityDelta}, type: ${body.type})`,
      metadata: {
        quantityDelta: body.quantityDelta,
        type: body.type,
        reason: body.reason,
      },
      ipAddress: extractIpFromRequest(req),
    });

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Inventory adjusted successfully.",
      data: result,
    });
  },
);

export const updateInventorySettingsController: RequestHandler = catchAsync(
  async (req, res) => {
    const { params, body } = res.locals.validated as {
      params: { variantId: string };
      body: UpdateInventorySettingsInput;
    };

    const inventory = await updateInventorySettings(params.variantId, body);

    await recordAuditLog({
      actor: extractActorFromRequest(req),
      action: "INVENTORY_SETTINGS_UPDATED",
      entityType: "Inventory",
      entityId: params.variantId,
      summary: `Updated inventory settings for variant ${params.variantId}`,
      metadata: { ...body },
      ipAddress: extractIpFromRequest(req),
    });

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Inventory settings updated successfully.",
      data: { inventory },
    });
  },
);
