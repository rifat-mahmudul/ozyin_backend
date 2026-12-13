import { RequestHandler } from "express";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { listAuditLogsAdmin } from "./audit-log.service.js";
import { ListAuditLogsQuery } from "./audit-log.validation.js";

export const listAuditLogsController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { query } = res.locals.validated as { query: ListAuditLogsQuery };
    const result = await listAuditLogsAdmin(query);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Audit logs retrieved successfully.",
      data: { auditLogs: result.items },
      meta: result.meta,
    });
  },
);
