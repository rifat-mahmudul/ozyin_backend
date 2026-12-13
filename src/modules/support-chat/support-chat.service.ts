import { randomUUID } from "node:crypto";

import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import {
  Prisma,
  SupportConversationStatus,
  SupportSenderRole,
} from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/ApiError.js";
import { buildPaginationMeta, parsePagination } from "../../utils/pagination.js";
import { publishRealtimeNotification } from "../notifications/realtime-notification.service.js";
import {
  ListAdminConversationsQuery,
  StartSupportConversationInput,
} from "./support-chat.validation.js";

export const startSupportConversation = async (
  input: StartSupportConversationInput,
  user?: { id: string; name?: string; email?: string } | null,
) => {
  const guestToken = user ? null : `sup_${randomUUID()}`;
  const now = new Date();
  const preview = input.message.slice(0, 140);

  const conversation = await prisma.supportConversation.create({
    data: {
      userId: user?.id ?? null,
      guestToken,
      customerName: input.customerName,
      customerEmail: input.customerEmail,
      customerPhone: input.customerPhone ?? null,
      subject: input.subject,
      status: SupportConversationStatus.OPEN,
      lastMessageAt: now,
      lastMessagePreview: preview,
      unreadForAdmin: 1,
      unreadForCustomer: 0,
      messages: {
        create: {
          senderId: user?.id ?? null,
          senderRole: SupportSenderRole.CUSTOMER,
          senderName: input.customerName,
          body: input.message,
        },
      },
    },
    include: {
      messages: { orderBy: { createdAt: "asc" } },
    },
  });

  publishRealtimeNotification({
    type: "SUPPORT_CHAT",
    severity: "info",
    title: `New Support Chat: ${conversation.subject}`,
    message: `${conversation.customerName}: ${preview}`,
    href: `/admin/support?id=${conversation.id}`,
    meta: { conversationId: conversation.id, senderRole: "CUSTOMER" },
  });

  return { conversation, guestToken };
};

export const listMyConversations = async (
  userId?: string | null,
  guestToken?: string | null,
) => {
  if (!userId && !guestToken) {
    return [];
  }

  return prisma.supportConversation.findMany({
    where: userId ? { userId } : { guestToken: guestToken! },
    orderBy: { lastMessageAt: "desc" },
    take: 20,
    include: {
      _count: { select: { messages: true } },
    },
  });
};

export const getCustomerConversation = async (
  id: string,
  userId?: string | null,
  guestToken?: string | null,
) => {
  const conv = await prisma.supportConversation.findUnique({
    where: { id },
    include: {
      messages: { orderBy: { createdAt: "asc" } },
    },
  });

  if (!conv) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Support conversation not found.");
  }

  const ownsByUser = Boolean(userId && conv.userId === userId);
  const ownsByGuest = Boolean(guestToken && conv.guestToken === guestToken);
  if (!ownsByUser && !ownsByGuest) {
    throw new ApiError(HTTP_STATUS.FORBIDDEN, "Access denied to this conversation.");
  }

  if (conv.unreadForCustomer > 0 || conv.messages.some((m) => m.senderRole === SupportSenderRole.STAFF && !m.seenAt)) {
    const now = new Date();
    await prisma.$transaction([
      prisma.supportMessage.updateMany({
        where: {
          conversationId: id,
          senderRole: SupportSenderRole.STAFF,
          seenAt: null,
        },
        data: { seenAt: now },
      }),
      prisma.supportConversation.update({
        where: { id },
        data: { unreadForCustomer: 0 },
      }),
    ]);

    return {
      ...conv,
      unreadForCustomer: 0,
      messages: conv.messages.map((m) =>
        m.senderRole === SupportSenderRole.STAFF && !m.seenAt
          ? { ...m, seenAt: now }
          : m,
      ),
    };
  }

  return conv;
};

export const setCustomerConversationReadState = async (
  id: string,
  seen: boolean,
  userId?: string | null,
) => {
  const conv = await prisma.supportConversation.findUnique({
    where: { id },
    select: { id: true, userId: true },
  });

  if (!conv) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Support conversation not found.");
  }

  if (!userId || conv.userId !== userId) {
    throw new ApiError(HTTP_STATUS.FORBIDDEN, "Access denied to this conversation.");
  }

  const now = new Date();
  if (seen) {
    const [, updated] = await prisma.$transaction([
      prisma.supportMessage.updateMany({
        where: {
          conversationId: id,
          senderRole: SupportSenderRole.STAFF,
          seenAt: null,
        },
        data: { seenAt: now },
      }),
      prisma.supportConversation.update({
        where: { id },
        data: { unreadForCustomer: 0 },
        select: { id: true, unreadForCustomer: true },
      }),
    ]);
    return updated;
  }

  const latestStaffMsg = await prisma.supportMessage.findFirst({
    where: { conversationId: id, senderRole: SupportSenderRole.STAFF },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });

  return prisma.$transaction(async (tx) => {
    if (latestStaffMsg) {
      await tx.supportMessage.update({
        where: { id: latestStaffMsg.id },
        data: { seenAt: null },
      });
    }
    return tx.supportConversation.update({
      where: { id },
      data: { unreadForCustomer: latestStaffMsg ? 1 : 0 },
      select: { id: true, unreadForCustomer: true },
    });
  });
};

export const sendCustomerMessage = async (
  id: string,
  body: string,
  userId?: string | null,
  guestToken?: string | null,
) => {
  const conv = await prisma.supportConversation.findUnique({
    where: { id },
    select: {
      id: true,
      userId: true,
      guestToken: true,
      customerName: true,
      subject: true,
    },
  });

  if (!conv) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Support conversation not found.");
  }

  const ownsByUser = Boolean(userId && conv.userId === userId);
  const ownsByGuest = Boolean(guestToken && conv.guestToken === guestToken);
  if (!ownsByUser && !ownsByGuest) {
    throw new ApiError(HTTP_STATUS.FORBIDDEN, "Access denied to this conversation.");
  }

  const now = new Date();
  const preview = body.slice(0, 140);

  const [message] = await prisma.$transaction([
    prisma.supportMessage.create({
      data: {
        conversationId: id,
        senderId: userId ?? null,
        senderRole: SupportSenderRole.CUSTOMER,
        senderName: conv.customerName,
        body,
      },
    }),
    prisma.supportConversation.update({
      where: { id },
      data: {
        status: SupportConversationStatus.OPEN,
        lastMessageAt: now,
        lastMessagePreview: preview,
        unreadForAdmin: { increment: 1 },
      },
    }),
  ]);

  publishRealtimeNotification({
    type: "SUPPORT_CHAT",
    severity: "info",
    title: `Reply from ${conv.customerName}`,
    message: `${conv.subject}: ${preview}`,
    href: `/admin/support?id=${conv.id}`,
    meta: { conversationId: conv.id, senderRole: "CUSTOMER" },
  });

  return message;
};

export const listAdminConversations = async (
  query: ListAdminConversationsQuery,
) => {
  const { page, limit, skip } = parsePagination(query.page, query.limit ?? 30);

  const where: Prisma.SupportConversationWhereInput = {
    ...(query.status && { status: query.status }),
    ...(query.search && {
      OR: [
        { customerName: { contains: query.search, mode: "insensitive" } },
        { customerEmail: { contains: query.search, mode: "insensitive" } },
        { subject: { contains: query.search, mode: "insensitive" } },
        { customerPhone: { contains: query.search, mode: "insensitive" } },
      ],
    }),
  };

  const [items, total, openCount, pendingCount, resolvedCount, unreadAgg] =
    await Promise.all([
      prisma.supportConversation.findMany({
        where,
        orderBy: { lastMessageAt: "desc" },
        skip,
        take: limit,
        include: {
          assignedTo: { select: { id: true, name: true, email: true } },
          _count: { select: { messages: true } },
        },
      }),
      prisma.supportConversation.count({ where }),
      prisma.supportConversation.count({
        where: { status: SupportConversationStatus.OPEN },
      }),
      prisma.supportConversation.count({
        where: { status: SupportConversationStatus.PENDING },
      }),
      prisma.supportConversation.count({
        where: { status: SupportConversationStatus.RESOLVED },
      }),
      prisma.supportConversation.aggregate({
        _sum: { unreadForAdmin: true },
      }),
    ]);

  return {
    items,
    summary: {
      openCount,
      pendingCount,
      resolvedCount,
      totalUnread: unreadAgg._sum.unreadForAdmin ?? 0,
    },
    meta: buildPaginationMeta(page, limit, total),
  };
};

export const getAdminConversation = async (id: string) => {
  const conv = await prisma.supportConversation.findUnique({
    where: { id },
    include: {
      assignedTo: { select: { id: true, name: true, email: true } },
      messages: {
        orderBy: { createdAt: "asc" },
        include: {
          sender: { select: { id: true, name: true, role: true } },
        },
      },
    },
  });

  if (!conv) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Support conversation not found.");
  }

  if (conv.unreadForAdmin > 0 || conv.messages.some((m) => m.senderRole === SupportSenderRole.CUSTOMER && !m.seenAt)) {
    const now = new Date();
    await prisma.$transaction([
      prisma.supportMessage.updateMany({
        where: {
          conversationId: id,
          senderRole: SupportSenderRole.CUSTOMER,
          seenAt: null,
        },
        data: { seenAt: now },
      }),
      prisma.supportConversation.update({
        where: { id },
        data: { unreadForAdmin: 0 },
      }),
    ]);

    return {
      ...conv,
      unreadForAdmin: 0,
      messages: conv.messages.map((m) =>
        m.senderRole === SupportSenderRole.CUSTOMER && !m.seenAt
          ? { ...m, seenAt: now }
          : m,
      ),
    };
  }

  return { ...conv, unreadForAdmin: 0 };
};

export const setAdminConversationReadState = async (
  id: string,
  seen: boolean,
) => {
  const conv = await prisma.supportConversation.findUnique({
    where: { id },
    select: { id: true },
  });

  if (!conv) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Support conversation not found.");
  }

  const now = new Date();
  if (seen) {
    const [, updated] = await prisma.$transaction([
      prisma.supportMessage.updateMany({
        where: {
          conversationId: id,
          senderRole: SupportSenderRole.CUSTOMER,
          seenAt: null,
        },
        data: { seenAt: now },
      }),
      prisma.supportConversation.update({
        where: { id },
        data: { unreadForAdmin: 0 },
        select: { id: true, unreadForAdmin: true },
      }),
    ]);
    return updated;
  }

  const latestCustomerMsg = await prisma.supportMessage.findFirst({
    where: { conversationId: id, senderRole: SupportSenderRole.CUSTOMER },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });

  return prisma.$transaction(async (tx) => {
    if (latestCustomerMsg) {
      await tx.supportMessage.update({
        where: { id: latestCustomerMsg.id },
        data: { seenAt: null },
      });
    }
    return tx.supportConversation.update({
      where: { id },
      data: { unreadForAdmin: latestCustomerMsg ? 1 : 0 },
      select: { id: true, unreadForAdmin: true },
    });
  });
};

export const replyAdminConversation = async (
  id: string,
  body: string,
  actor: { id: string; name?: string; email?: string },
) => {
  const conv = await prisma.supportConversation.findUnique({
    where: { id },
    select: { id: true, assignedToId: true, customerName: true },
  });

  if (!conv) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Support conversation not found.");
  }

  const now = new Date();
  const preview = body.slice(0, 140);
  const senderName = actor.name || actor.email || "Ozyin Support";

  const [message] = await prisma.$transaction([
    prisma.supportMessage.create({
      data: {
        conversationId: id,
        senderId: actor.id,
        senderRole: SupportSenderRole.STAFF,
        senderName,
        body,
      },
    }),
    prisma.supportMessage.updateMany({
      where: {
        conversationId: id,
        senderRole: SupportSenderRole.CUSTOMER,
        seenAt: null,
      },
      data: { seenAt: now },
    }),
    prisma.supportConversation.update({
      where: { id },
      data: {
        status: SupportConversationStatus.PENDING,
        assignedToId: conv.assignedToId ?? actor.id,
        lastMessageAt: now,
        lastMessagePreview: preview,
        unreadForAdmin: 0,
        unreadForCustomer: { increment: 1 },
      },
    }),
  ]);

  return message;
};

export const updateConversationStatusAdmin = async (
  id: string,
  input: { status?: SupportConversationStatus; assignToMe?: boolean },
  actor: { id: string },
) => {
  const existing = await prisma.supportConversation.findUnique({
    where: { id },
    select: { id: true },
  });

  if (!existing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Support conversation not found.");
  }

  return prisma.supportConversation.update({
    where: { id },
    data: {
      ...(input.status && { status: input.status }),
      ...(input.assignToMe && { assignedToId: actor.id }),
    },
    include: {
      assignedTo: { select: { id: true, name: true, email: true } },
    },
  });
};
