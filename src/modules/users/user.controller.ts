import { RequestHandler } from "express";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { UserRole, UserStatus } from "../../generated/prisma/client.js";
import { ApiError } from "../../utils/ApiError.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import {
  extractActorFromRequest,
  extractIpFromRequest,
  recordAuditLog,
} from "../audit-logs/audit-log.service.js";
import {
  createStaffUserAdmin,
  exportCustomerSegmentsCsvAdmin,
  getUserAdmin,
  listCustomerSegmentsAdmin,
  listUsersAdmin,
  updateUserRoleAdmin,
  updateUserStatusAdmin,
} from "./user.service.js";
import {
  CreateStaffInput,
  CustomerSegmentsQuery,
  ListUsersQuery,
} from "./user.validation.js";

export const listUsersController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { query } = res.locals.validated as { query: ListUsersQuery };
    const result = await listUsersAdmin(query);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Users retrieved successfully.",
      data: { users: result.items },
      meta: result.meta,
    });
  },
);

export const getUserController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { params } = res.locals.validated as { params: { id: string } };
    const data = await getUserAdmin(params.id);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "User profile retrieved successfully.",
      data,
    });
  },
);

export const updateUserStatusController: RequestHandler = catchAsync(
  async (req, res) => {
    if (!req.user) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required.");
    }

    const { params, body } = res.locals.validated as {
      params: { id: string };
      body: { status: UserStatus };
    };

    const user = await updateUserStatusAdmin(params.id, body.status, req.user.id);

    await recordAuditLog({
      actor: extractActorFromRequest(req),
      action: "USER_STATUS_UPDATED",
      entityType: "User",
      entityId: params.id,
      summary: `Changed account ${user.email} status to ${body.status}`,
      metadata: { targetEmail: user.email, status: body.status },
      ipAddress: extractIpFromRequest(req),
    });

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "User status updated successfully.",
      data: { user },
    });
  },
);

export const updateUserRoleController: RequestHandler = catchAsync(
  async (req, res) => {
    if (!req.user) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required.");
    }

    const { params, body } = res.locals.validated as {
      params: { id: string };
      body: { role: UserRole };
    };

    const user = await updateUserRoleAdmin(params.id, body.role, req.user.id);

    await recordAuditLog({
      actor: extractActorFromRequest(req),
      action: "USER_ROLE_UPDATED",
      entityType: "User",
      entityId: params.id,
      summary: `Changed role of ${user.email} to ${body.role}`,
      metadata: { targetEmail: user.email, role: body.role },
      ipAddress: extractIpFromRequest(req),
    });

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "User role updated successfully.",
      data: { user },
    });
  },
);

export const createStaffController: RequestHandler = catchAsync(
  async (req, res) => {
    const { body } = res.locals.validated as { body: CreateStaffInput };
    const user = await createStaffUserAdmin(body);

    await recordAuditLog({
      actor: extractActorFromRequest(req),
      action: "STAFF_CREATED",
      entityType: "User",
      entityId: user.id,
      summary: `Created staff user ${user.email} (${user.role})`,
      metadata: { email: user.email, role: user.role },
      ipAddress: extractIpFromRequest(req),
    });

    sendResponse(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: "Staff member created successfully.",
      data: { user },
    });
  },
);

export const listCustomerSegmentsController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { query } = res.locals.validated as {
      query: CustomerSegmentsQuery;
    };
    const result = await listCustomerSegmentsAdmin(query);
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Customer segments retrieved successfully.",
      data: {
        customers: result.items,
        summary: result.summary,
      },
      meta: result.meta,
    });
  },
);

export const exportCustomerSegmentsCsvController: RequestHandler = catchAsync(
  async (req, res) => {
    const { query } = res.locals.validated as {
      query: CustomerSegmentsQuery;
    };
    const csv = await exportCustomerSegmentsCsvAdmin(query);

    await recordAuditLog({
      actor: extractActorFromRequest(req),
      action: "CUSTOMER_AUDIENCE_EXPORTED",
      entityType: "User",
      summary: `Exported ${query.segment} customer audience CSV`,
      metadata: { segment: query.segment, search: query.search ?? null },
      ipAddress: extractIpFromRequest(req),
    });

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="OZYIN-audience-${query.segment.toLowerCase()}.csv"`,
    );
    res.status(HTTP_STATUS.OK).send(csv);
  },
);
