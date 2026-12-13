import { RequestHandler } from "express";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { ApiError } from "../../utils/ApiError.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import {
  extractActorFromRequest,
  extractIpFromRequest,
} from "../audit-logs/audit-log.service.js";
import {
  checkProductReviewEligibility,
  createVerifiedReview,
  deleteReviewAdmin,
  listAdminReviews,
  listPublicProductReviews,
  moderateReviewAdmin,
} from "./review.service.js";
import {
  CreateReviewInput,
  ListAdminReviewsQuery,
  ModerateReviewInput,
  PublicProductReviewsQuery,
} from "./review.validation.js";

export const checkReviewEligibilityController: RequestHandler = catchAsync(
  async (req, res) => {
    if (!req.user) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required.");
    }
    const { params } = res.locals.validated as {
      params: { productId: string };
    };
    const eligibility = await checkProductReviewEligibility(
      req.user.id,
      params.productId,
    );
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Review eligibility retrieved.",
      data: { eligibility },
    });
  },
);

export const listPublicProductReviewsController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { params, query } = res.locals.validated as {
      params: { productId: string };
      query: PublicProductReviewsQuery;
    };

    const result = await listPublicProductReviews(params.productId, query);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Product reviews retrieved successfully.",
      data: {
        reviews: result.items,
        summary: result.summary,
      },
      meta: result.meta,
    });
  },
);

export const createVerifiedReviewController: RequestHandler = catchAsync(
  async (req, res) => {
    if (!req.user) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required.");
    }

    const { body } = res.locals.validated as { body: CreateReviewInput };
    const review = await createVerifiedReview(req.user.id, body);

    sendResponse(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: "Thank you for reviewing your purchase!",
      data: { review },
    });
  },
);

export const listAdminReviewsController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { query } = res.locals.validated as { query: ListAdminReviewsQuery };
    const result = await listAdminReviews(query);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Reviews retrieved successfully.",
      data: { reviews: result.items },
      meta: result.meta,
    });
  },
);

export const moderateReviewController: RequestHandler = catchAsync(
  async (req, res) => {
    const { params, body } = res.locals.validated as {
      params: { id: string };
      body: ModerateReviewInput;
    };

    const review = await moderateReviewAdmin(
      params.id,
      body,
      extractActorFromRequest(req),
      extractIpFromRequest(req),
    );

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Review updated successfully.",
      data: { review },
    });
  },
);

export const deleteReviewController: RequestHandler = catchAsync(
  async (req, res) => {
    const { params } = res.locals.validated as { params: { id: string } };
    await deleteReviewAdmin(
      params.id,
      extractActorFromRequest(req),
      extractIpFromRequest(req),
    );

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Review deleted successfully.",
    });
  },
);
