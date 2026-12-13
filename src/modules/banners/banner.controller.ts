import { RequestHandler } from "express";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import {
  extractActorFromRequest,
  extractIpFromRequest,
} from "../audit-logs/audit-log.service.js";
import {
  createBannerAdmin,
  deleteBannerAdmin,
  getPublicHeroBanners,
  listBannersAdmin,
  updateBannerAdmin,
} from "./banner.service.js";
import type {
  CreateBannerInput,
  ListBannersQuery,
  UpdateBannerInput,
} from "./banner.validation.js";

export const getPublicBannersController: RequestHandler = catchAsync(
  async (_req, res) => {
    const data = await getPublicHeroBanners();
    res.setHeader(
      "Cache-Control",
      "public, max-age=60, stale-while-revalidate=120",
    );
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Hero banners retrieved successfully.",
      data,
    });
  },
);

export const listBannersController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { query } = res.locals.validated as { query: ListBannersQuery };
    const banners = await listBannersAdmin(query);
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Hero banners retrieved successfully.",
      data: { banners },
    });
  },
);

export const createBannerController: RequestHandler = catchAsync(
  async (req, res) => {
    const { body } = res.locals.validated as { body: CreateBannerInput };
    const banner = await createBannerAdmin(
      body,
      extractActorFromRequest(req),
      extractIpFromRequest(req),
    );
    sendResponse(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: "Hero banner created successfully.",
      data: { banner },
    });
  },
);

export const updateBannerController: RequestHandler = catchAsync(
  async (req, res) => {
    const { params, body } = res.locals.validated as {
      params: { id: string };
      body: UpdateBannerInput;
    };
    const banner = await updateBannerAdmin(
      params.id,
      body,
      extractActorFromRequest(req),
      extractIpFromRequest(req),
    );
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Hero banner updated successfully.",
      data: { banner },
    });
  },
);

export const deleteBannerController: RequestHandler = catchAsync(
  async (req, res) => {
    const { params } = res.locals.validated as { params: { id: string } };
    await deleteBannerAdmin(
      params.id,
      extractActorFromRequest(req),
      extractIpFromRequest(req),
    );
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Hero banner deleted successfully.",
    });
  },
);
