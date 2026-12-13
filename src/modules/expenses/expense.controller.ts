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
  createExpenseAdmin,
  deleteExpenseAdmin,
  listExpensesAdmin,
  updateExpenseAdmin,
} from "./expense.service.js";
import {
  CreateExpenseInput,
  ListExpensesQuery,
  UpdateExpenseInput,
} from "./expense.validation.js";

export const listExpensesController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { query } = res.locals.validated as { query: ListExpensesQuery };
    const result = await listExpensesAdmin(query);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Expenses retrieved successfully.",
      data: {
        expenses: result.items,
        totalAmount: result.totalAmount,
      },
      meta: result.meta,
    });
  },
);

export const createExpenseController: RequestHandler = catchAsync(
  async (req, res) => {
    if (!req.user) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required.");
    }

    const { body } = res.locals.validated as { body: CreateExpenseInput };
    const expense = await createExpenseAdmin(body, req.user.id);

    await recordAuditLog({
      actor: extractActorFromRequest(req),
      action: "EXPENSE_CREATED",
      entityType: "Expense",
      entityId: expense.id,
      summary: `Recorded ${expense.category} expense "${expense.title}" (${expense.amount} BDT)`,
      metadata: { category: expense.category, amount: expense.amount },
      ipAddress: extractIpFromRequest(req),
    });

    sendResponse(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: "Expense recorded successfully.",
      data: { expense },
    });
  },
);

export const updateExpenseController: RequestHandler = catchAsync(
  async (req, res) => {
    const { params, body } = res.locals.validated as {
      params: { id: string };
      body: UpdateExpenseInput;
    };
    const expense = await updateExpenseAdmin(params.id, body);

    await recordAuditLog({
      actor: extractActorFromRequest(req),
      action: "EXPENSE_UPDATED",
      entityType: "Expense",
      entityId: expense.id,
      summary: `Updated expense "${expense.title}" (${expense.amount} BDT)`,
      metadata: { category: expense.category, amount: expense.amount },
      ipAddress: extractIpFromRequest(req),
    });

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Expense updated successfully.",
      data: { expense },
    });
  },
);

export const deleteExpenseController: RequestHandler = catchAsync(
  async (req, res) => {
    const { params } = res.locals.validated as { params: { id: string } };
    await deleteExpenseAdmin(params.id);

    await recordAuditLog({
      actor: extractActorFromRequest(req),
      action: "EXPENSE_DELETED",
      entityType: "Expense",
      entityId: params.id,
      summary: `Deleted expense ${params.id}`,
      ipAddress: extractIpFromRequest(req),
    });

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Expense deleted successfully.",
    });
  },
);
