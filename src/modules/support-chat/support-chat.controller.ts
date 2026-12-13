import { RequestHandler } from "express";

import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import {
  getAdminConversation,
  getCustomerConversation,
  listAdminConversations,
  listMyConversations,
  replyAdminConversation,
  sendCustomerMessage,
  setAdminConversationReadState,
  setCustomerConversationReadState,
  startSupportConversation,
  updateConversationStatusAdmin,
} from "./support-chat.service.js";
import {
  ListAdminConversationsQuery,
  StartSupportConversationInput,
} from "./support-chat.validation.js";

export const startSupportConversationController: RequestHandler = catchAsync(
  async (req, res) => {
    const { body } = res.locals.validated as {
      body: StartSupportConversationInput;
    };
    const result = await startSupportConversation(body, req.user);
    sendResponse(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: "Support conversation started",
      data: result,
    });
  },
);

export const listMyConversationsController: RequestHandler = catchAsync(
  async (req, res) => {
    const guestToken = req.get("x-support-guest-token");
    const items = await listMyConversations(req.user?.id, guestToken);
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Support conversations fetched",
      data: { items },
    });
  },
);

export const getCustomerConversationController: RequestHandler = catchAsync(
  async (req, res) => {
    const guestToken = req.get("x-support-guest-token");
    const conversation = await getCustomerConversation(
      String(req.params.id),
      req.user?.id,
      guestToken,
    );
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Conversation fetched",
      data: { conversation },
    });
  },
);

export const sendCustomerMessageController: RequestHandler = catchAsync(
  async (req, res) => {
    const { body } = res.locals.validated as {
      body: { body: string };
    };
    const guestToken = req.get("x-support-guest-token");
    const message = await sendCustomerMessage(
      String(req.params.id),
      body.body,
      req.user?.id,
      guestToken,
    );
    sendResponse(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: "Message sent",
      data: { message },
    });
  },
);

export const listAdminConversationsController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { query } = res.locals.validated as {
      query: ListAdminConversationsQuery;
    };
    const data = await listAdminConversations(query);
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Support inbox fetched",
      data: { items: data.items, summary: data.summary },
      meta: data.meta,
    });
  },
);

export const getAdminConversationController: RequestHandler = catchAsync(
  async (req, res) => {
    const conversation = await getAdminConversation(String(req.params.id));
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Conversation details fetched",
      data: { conversation },
    });
  },
);

export const replyAdminConversationController: RequestHandler = catchAsync(
  async (req, res) => {
    const { body } = res.locals.validated as { body: { body: string } };
    const message = await replyAdminConversation(
      String(req.params.id),
      body.body,
      req.user!,
    );
    sendResponse(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: "Support reply sent",
      data: { message },
    });
  },
);

export const setCustomerReadStateController: RequestHandler = catchAsync(
  async (req, res) => {
    const { body } = res.locals.validated as { body: { seen: boolean } };
    const conversation = await setCustomerConversationReadState(
      String(req.params.id),
      body.seen,
      req.user?.id,
    );
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: body.seen ? "Conversation marked as seen" : "Conversation marked as unseen",
      data: { conversation },
    });
  },
);

export const setAdminReadStateController: RequestHandler = catchAsync(
  async (req, res) => {
    const { body } = res.locals.validated as { body: { seen: boolean } };
    const conversation = await setAdminConversationReadState(
      String(req.params.id),
      body.seen,
    );
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: body.seen ? "Conversation marked as seen" : "Conversation marked as unseen",
      data: { conversation },
    });
  },
);

export const updateConversationStatusController: RequestHandler = catchAsync(
  async (req, res) => {
    const { body } = res.locals.validated as {
      body: { status?: "OPEN" | "PENDING" | "RESOLVED"; assignToMe?: boolean };
    };
    const conversation = await updateConversationStatusAdmin(
      String(req.params.id),
      body,
      req.user!,
    );
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Conversation updated",
      data: { conversation },
    });
  },
);
