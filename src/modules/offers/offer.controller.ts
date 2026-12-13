import { RequestHandler } from "express";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { DeliveryZone, Prisma } from "../../generated/prisma/client.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import { getStoreSettings } from "../settings/setting.service.js";
import {
  createOfferAdmin,
  deleteOfferAdmin,
  evaluateBestAutoOffer,
  getActivePopupOffers,
  getOfferAdmin,
  listOffersAdmin,
  updateOfferAdmin,
} from "./offer.service.js";
import {
  CreateOfferInput,
  ListOffersQuery,
  UpdateOfferInput,
} from "./offer.validation.js";

export const getPopupOffersController: RequestHandler = catchAsync(
  async (_req, res) => {
    const offers = await getActivePopupOffers();
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Active popup offers retrieved successfully.",
      data: { offers },
    });
  },
);

export const evaluateOfferController: RequestHandler = catchAsync(
  async (req, res) => {
    const { body } = res.locals.validated as {
      body: {
        subtotal: number;
        deliveryZone?: DeliveryZone;
        email?: string;
        phone?: string;
      };
    };

    const settings = await getStoreSettings();
    const baseDelivery =
      body.deliveryZone === DeliveryZone.OUTSIDE_DHAKA
        ? settings.outsideDhakaDeliveryCharge
        : settings.insideDhakaDeliveryCharge;

    const evaluated = await evaluateBestAutoOffer({
      subtotal: new Prisma.Decimal(body.subtotal.toFixed(2)),
      userId: req.user?.id,
    });

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Offer evaluation complete.",
      data: evaluated
        ? {
            eligible: true,
            offer: evaluated.offer,
            discountAmount: evaluated.discountAmount.toFixed(2),
            freeDelivery: evaluated.freeDelivery,
            effectiveDeliveryCharge: evaluated.freeDelivery
              ? "0.00"
              : baseDelivery.toFixed(2),
          }
        : {
            eligible: false,
            offer: null,
            discountAmount: "0.00",
            freeDelivery: false,
            effectiveDeliveryCharge: baseDelivery.toFixed(2),
          },
    });
  },
);

export const listOffersController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { query } = res.locals.validated as { query: ListOffersQuery };
    const result = await listOffersAdmin(query);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Offers retrieved successfully.",
      data: { offers: result.items },
      meta: result.meta,
    });
  },
);

export const getOfferController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { params } = res.locals.validated as { params: { id: string } };
    const offer = await getOfferAdmin(params.id);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Offer retrieved successfully.",
      data: { offer },
    });
  },
);

export const createOfferController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { body } = res.locals.validated as { body: CreateOfferInput };
    const offer = await createOfferAdmin(body);

    sendResponse(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: "Offer created successfully.",
      data: { offer },
    });
  },
);

export const updateOfferController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { params, body } = res.locals.validated as {
      params: { id: string };
      body: UpdateOfferInput;
    };
    const offer = await updateOfferAdmin(params.id, body);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Offer updated successfully.",
      data: { offer },
    });
  },
);

export const deleteOfferController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { params } = res.locals.validated as { params: { id: string } };
    await deleteOfferAdmin(params.id);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Offer deleted successfully.",
    });
  },
);
