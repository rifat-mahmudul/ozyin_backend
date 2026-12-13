import { RequestHandler } from "express";

import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { UserRole } from "../../generated/prisma/client.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import {
  createCategory,
  deleteCategory,
  getCategoryByIdentifier,
  listCategories,
  updateCategory,
} from "./category.service.js";
import {
  CreateCategoryInput,
  ListCategoriesQuery,
  UpdateCategoryInput,
} from "./category.validation.js";

const canViewInactiveCatalog = (role?: UserRole): boolean =>
  role === UserRole.ADMIN || role === UserRole.MODERATOR;

export const createCategoryController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { body } = res.locals.validated as { body: CreateCategoryInput };
    const category = await createCategory(body);

    sendResponse(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: "Category created successfully.",
      data: { category },
    });
  },
);

export const listCategoriesController: RequestHandler = catchAsync(
  async (req, res) => {
    const { query } = res.locals.validated as { query: ListCategoriesQuery };
    const result = await listCategories(
      query,
      canViewInactiveCatalog(req.user?.role),
    );

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Categories retrieved successfully.",
      data: { categories: result.items },
      meta: result.meta,
    });
  },
);

export const getCategoryController: RequestHandler = catchAsync(
  async (req, res) => {
    const { params } = res.locals.validated as {
      params: { identifier: string };
    };

    const category = await getCategoryByIdentifier(
      params.identifier,
      canViewInactiveCatalog(req.user?.role),
    );

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Category retrieved successfully.",
      data: { category },
    });
  },
);

export const updateCategoryController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { params, body } = res.locals.validated as {
      params: { id: string };
      body: UpdateCategoryInput;
    };

    const category = await updateCategory(params.id, body);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Category updated successfully.",
      data: { category },
    });
  },
);

export const deleteCategoryController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { params } = res.locals.validated as {
      params: { id: string };
    };

    await deleteCategory(params.id);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Category deleted successfully.",
    });
  },
);
