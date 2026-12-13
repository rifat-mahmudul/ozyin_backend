import { RequestHandler } from "express";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { ApiError } from "../../utils/ApiError.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import {
  createUserAddress,
  deleteUserAddress,
  listUserAddresses,
  updateUserAddress,
} from "./address.service.js";
import {
  CreateAddressInput,
  UpdateAddressInput,
} from "./address.validation.js";

export const listAddressesController: RequestHandler = catchAsync(
  async (req, res) => {
    if (!req.user) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required.");
    }

    const addresses = await listUserAddresses(req.user.id);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Addresses retrieved successfully.",
      data: { addresses },
    });
  },
);

export const createAddressController: RequestHandler = catchAsync(
  async (req, res) => {
    if (!req.user) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required.");
    }

    const { body } = res.locals.validated as { body: CreateAddressInput };
    const address = await createUserAddress(req.user.id, body);

    sendResponse(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: "Address saved successfully.",
      data: { address },
    });
  },
);

export const updateAddressController: RequestHandler = catchAsync(
  async (req, res) => {
    if (!req.user) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required.");
    }

    const { params, body } = res.locals.validated as {
      params: { id: string };
      body: UpdateAddressInput;
    };

    const address = await updateUserAddress(req.user.id, params.id, body);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Address updated successfully.",
      data: { address },
    });
  },
);

export const deleteAddressController: RequestHandler = catchAsync(
  async (req, res) => {
    if (!req.user) {
      throw new ApiError(HTTP_STATUS.UNAUTHORIZED, "Authentication required.");
    }

    const { params } = res.locals.validated as { params: { id: string } };
    await deleteUserAddress(req.user.id, params.id);

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Address deleted successfully.",
    });
  },
);
