import { RequestHandler } from "express";

import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import {
  getMyRecentlyViewedProducts,
  listProductViewsAdmin,
  recordProductView,
  sendProductViewMarketingAdmin,
} from "./product-view.service.js";
import {
  ListProductViewsQuery,
  RecordProductViewInput,
  SendProductViewMarketingInput,
} from "./product-view.validation.js";

export const recordProductViewController: RequestHandler = catchAsync(
  async (req, res) => {
    const { params, body } = res.locals.validated as {
      params: { identifier: string };
      body?: RecordProductViewInput;
    };

    const view = await recordProductView(params.identifier, req.user?.id, body);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Product view recorded.",
      data: view,
    });
  },
);

export const listMyProductViewsController: RequestHandler = catchAsync(
  async (req, res) => {
    const views = await getMyRecentlyViewedProducts(req.user!.id);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Recently viewed products retrieved successfully.",
      data: { views },
    });
  },
);

export const listProductViewsAdminController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { query } = res.locals.validated as { query: ListProductViewsQuery };
    const result = await listProductViewsAdmin(query);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Tracked product views retrieved successfully.",
      data: {
        views: result.items,
        summary: result.summary,
      },
      meta: result.meta,
    });
  },
);

export const sendProductViewMarketingController: RequestHandler = catchAsync(
  async (req, res) => {
    const { params, body } = res.locals.validated as {
      params: { id: string };
      body: SendProductViewMarketingInput;
    };

    const result = await sendProductViewMarketingAdmin(
      params.id,
      body,
      req.user
        ? { id: req.user.id, email: req.user.email, role: req.user.role }
        : null,
      req.ip,
    );

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: `Marketing outreach sent via ${body.channel}.`,
      data: { outreach: result },
    });
  },
);
