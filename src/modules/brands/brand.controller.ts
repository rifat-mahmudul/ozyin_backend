import { RequestHandler } from "express";

import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { UserRole } from "../../generated/prisma/client.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import {
  createBrand,
  deleteBrand,
  getBrandByIdentifier,
  listBrands,
  updateBrand,
} from "./brand.service.js";
import {
  CreateBrandInput,
  ListBrandsQuery,
  UpdateBrandInput,
} from "./brand.validation.js";

const canViewInactiveCatalog = (role?: UserRole): boolean =>
  role === UserRole.ADMIN || role === UserRole.MODERATOR;

export const createBrandController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { body } = res.locals.validated as { body: CreateBrandInput };
    const brand = await createBrand(body);

    sendResponse(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: "Brand created successfully.",
      data: { brand },
    });
  },
);

export const listBrandsController: RequestHandler = catchAsync(
  async (req, res) => {
    const { query } = res.locals.validated as { query: ListBrandsQuery };
    const result = await listBrands(
      query,
      canViewInactiveCatalog(req.user?.role),
    );

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Brands retrieved successfully.",
      data: { brands: result.items },
      meta: result.meta,
    });
  },
);

export const getBrandController: RequestHandler = catchAsync(
  async (req, res) => {
    const { params } = res.locals.validated as {
      params: { identifier: string };
    };

    const brand = await getBrandByIdentifier(
      params.identifier,
      canViewInactiveCatalog(req.user?.role),
    );

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Brand retrieved successfully.",
      data: { brand },
    });
  },
);

export const updateBrandController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { params, body } = res.locals.validated as {
      params: { id: string };
      body: UpdateBrandInput;
    };

    const brand = await updateBrand(params.id, body);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Brand updated successfully.",
      data: { brand },
    });
  },
);

export const deleteBrandController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { params } = res.locals.validated as { params: { id: string } };

    await deleteBrand(params.id);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Brand deleted successfully.",
    });
  },
);
