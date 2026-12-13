import { RequestHandler } from "express";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import {
  createBundleAdmin,
  deleteBundleAdmin,
  listActiveBundlesPublic,
  listBundlesAdmin,
  updateBundleAdmin,
} from "./bundle.service.js";
import {
  CreateBundleInput,
  ListBundlesQuery,
  UpdateBundleInput,
} from "./bundle.validation.js";

export const listActiveBundlesController: RequestHandler = catchAsync(
  async (_req, res) => {
    const bundles = await listActiveBundlesPublic();
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Active product bundles retrieved successfully.",
      data: { bundles },
    });
  },
);

export const listBundlesAdminController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { query } = res.locals.validated as { query: ListBundlesQuery };
    const result = await listBundlesAdmin(query);
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Product bundles retrieved successfully.",
      data: { bundles: result.items },
      meta: result.meta,
    });
  },
);

export const createBundleController: RequestHandler = catchAsync(
  async (req, res) => {
    const { body } = res.locals.validated as { body: CreateBundleInput };
    const bundle = await createBundleAdmin(body, req.user ?? null, req.ip);
    sendResponse(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: "Product bundle created successfully.",
      data: { bundle },
    });
  },
);

export const updateBundleController: RequestHandler = catchAsync(
  async (req, res) => {
    const { params, body } = res.locals.validated as {
      params: { id: string };
      body: UpdateBundleInput;
    };
    const bundle = await updateBundleAdmin(
      params.id,
      body,
      req.user ?? null,
      req.ip,
    );
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Product bundle updated successfully.",
      data: { bundle },
    });
  },
);

export const deleteBundleController: RequestHandler = catchAsync(
  async (req, res) => {
    const { params } = res.locals.validated as { params: { id: string } };
    const result = await deleteBundleAdmin(params.id, req.user ?? null, req.ip);
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Product bundle deleted successfully.",
      data: result,
    });
  },
);
