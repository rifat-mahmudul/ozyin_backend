import { Router } from "express";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { UserRole } from "../../generated/prisma/client.js";
import { requireAuth, requireRole } from "../../middlewares/auth.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.middleware.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import {
  getAnalyticsOverview,
  getFinancialAnalytics,
  getGrowthAnalytics,
} from "./analytics.service.js";
import {
  FinancialAnalyticsQuery,
  financialAnalyticsQuerySchema,
} from "./analytics.validation.js";

const router = Router();

router.get(
  "/overview",
  requireAuth,
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  catchAsync(async (_req, res) => {
    const overview = await getAnalyticsOverview();
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Analytics overview retrieved successfully.",
      data: { overview },
    });
  }),
);

router.get(
  "/financial",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(financialAnalyticsQuerySchema),
  catchAsync(async (_req, res) => {
    const { query } = res.locals.validated as {
      query: FinancialAnalyticsQuery;
    };
    const financial = await getFinancialAnalytics(query);
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Financial analytics retrieved successfully.",
      data: { financial },
    });
  }),
);

router.get(
  "/growth",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(financialAnalyticsQuerySchema),
  catchAsync(async (_req, res) => {
    const { query } = res.locals.validated as {
      query: FinancialAnalyticsQuery;
    };
    const growth = await getGrowthAnalytics(query);
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Growth & marketing analytics retrieved successfully.",
      data: { growth },
    });
  }),
);

export default router;
