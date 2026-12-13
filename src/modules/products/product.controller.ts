import { RequestHandler } from "express";

import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import {
  getAdminMerchandisingInsights,
  getPersonalizedProducts,
  getProductRecommendations,
  getTrendingProducts,
} from "./merchandising.service.js";
import {
  addProductImage,
  addProductVariant,
  bulkUpdateProductStatus,
  createProduct,
  deleteProduct,
  deleteProductImage,
  deleteProductVariant,
  getProductByIdentifier,
  listProducts,
  updateProduct,
  updateProductImage,
  updateProductVariant,
} from "./product.service.js";
import {
  BulkUpdateProductStatusInput,
  CreateProductInput,
  ListProductsQuery,
  ProductImageInput,
  UpdateProductImageInput,
  UpdateProductInput,
  UpdateVariantInput,
  VariantInput,
} from "./product.validation.js";

export const createProductController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { body } = res.locals.validated as { body: CreateProductInput };
    const product = await createProduct(body);

    sendResponse(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: "Product created successfully.",
      data: { product },
    });
  },
);

export const listProductsController: RequestHandler = catchAsync(
  async (req, res) => {
    const { query } = res.locals.validated as { query: ListProductsQuery };
    const result = await listProducts(query, { role: req.user?.role });

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Products retrieved successfully.",
      data: { products: result.items },
      meta: result.meta,
    });
  },
);

export const getProductController: RequestHandler = catchAsync(
  async (req, res) => {
    const { params } = res.locals.validated as {
      params: { identifier: string };
    };
    const product = await getProductByIdentifier(params.identifier, {
      role: req.user?.role,
    });

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Product retrieved successfully.",
      data: { product },
    });
  },
);

export const updateProductController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { params, body } = res.locals.validated as {
      params: { id: string };
      body: UpdateProductInput;
    };
    const product = await updateProduct(params.id, body);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Product updated successfully.",
      data: { product },
    });
  },
);

export const deleteProductController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { params } = res.locals.validated as { params: { id: string } };
    await deleteProduct(params.id);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Product deleted successfully.",
    });
  },
);

export const bulkUpdateProductStatusController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { body } = res.locals.validated as {
      body: BulkUpdateProductStatusInput;
    };
    const result = await bulkUpdateProductStatus(body);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: `Updated ${result.updatedCount} product(s) to ${body.status}.`,
      data: result,
    });
  },
);

export const addVariantController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { params, body } = res.locals.validated as {
      params: { id: string };
      body: VariantInput;
    };
    const variant = await addProductVariant(params.id, body);

    sendResponse(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: "Product variant added successfully.",
      data: { variant },
    });
  },
);

export const updateVariantController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { params, body } = res.locals.validated as {
      params: { id: string; variantId: string };
      body: UpdateVariantInput;
    };
    const variant = await updateProductVariant(
      params.id,
      params.variantId,
      body,
    );

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Product variant updated successfully.",
      data: { variant },
    });
  },
);

export const deleteVariantController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { params } = res.locals.validated as {
      params: { id: string; variantId: string };
    };
    await deleteProductVariant(params.id, params.variantId);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Product variant deleted successfully.",
    });
  },
);

export const addProductImageController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { params, body } = res.locals.validated as {
      params: { id: string };
      body: ProductImageInput;
    };
    const image = await addProductImage(params.id, body);

    sendResponse(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: "Product image added successfully.",
      data: { image },
    });
  },
);

export const updateProductImageController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { params, body } = res.locals.validated as {
      params: { id: string; imageId: string };
      body: UpdateProductImageInput;
    };
    const image = await updateProductImage(params.id, params.imageId, body);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Product image updated successfully.",
      data: { image },
    });
  },
);

export const deleteProductImageController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { params } = res.locals.validated as {
      params: { id: string; imageId: string };
    };
    await deleteProductImage(params.id, params.imageId);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Product image deleted successfully.",
    });
  },
);

export const listTrendingProductsController: RequestHandler = catchAsync(
  async (req, res) => {
    const rawPage = Number(req.query.page ?? 1);
    const rawLimit = Number(req.query.limit ?? 12);
    const page = Number.isFinite(rawPage)
      ? Math.min(10000, Math.max(1, Math.floor(rawPage)))
      : 1;
    const limit = Number.isFinite(rawLimit)
      ? Math.min(50, Math.max(1, Math.floor(rawLimit)))
      : 12;
    const category =
      typeof req.query.category === "string" ? req.query.category : undefined;

    const result = await getTrendingProducts(
      { page, limit, category },
      { role: req.user?.role },
    );

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Trending products retrieved successfully.",
      data: { products: result.items },
      meta: result.meta,
    });
  },
);

export const listPersonalizedProductsController: RequestHandler = catchAsync(
  async (req, res) => {
    const rawLimit = Number(req.query.limit ?? 12);
    const limit = Number.isFinite(rawLimit)
      ? Math.min(50, Math.max(1, Math.floor(rawLimit)))
      : 12;
    const result = await getPersonalizedProducts(
      { userId: req.user?.id, role: req.user?.role },
      limit,
    );

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Personalized products retrieved successfully.",
      data: result,
    });
  },
);

export const getProductRecommendationsController: RequestHandler = catchAsync(
  async (req, res) => {
    const { params } = res.locals.validated as {
      params: { identifier: string };
    };
    const limit = Number(req.query.limit ?? 6) || 6;
    const recommendations = await getProductRecommendations(
      params.identifier,
      { role: req.user?.role },
      limit,
    );

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Product recommendations retrieved successfully.",
      data: { recommendations },
    });
  },
);

export const getAdminMerchandisingInsightsController: RequestHandler =
  catchAsync(async (req, res) => {
    const limit = Number(req.query.limit ?? 25) || 25;
    const insights = await getAdminMerchandisingInsights(limit);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Merchandising insights retrieved successfully.",
      data: { insights },
    });
  });
