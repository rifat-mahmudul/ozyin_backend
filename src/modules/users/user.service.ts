import bcrypt from "bcryptjs";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import {
  OrderStatus,
  Prisma,
  UserRole,
  UserStatus,
} from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/ApiError.js";
import { buildPaginationMeta, parsePagination } from "../../utils/pagination.js";
import {
  CreateStaffInput,
  CustomerSegmentsQuery,
  ListUsersQuery,
} from "./user.validation.js";
import { publishRealtimeNotification } from "../notifications/realtime-notification.service.js";

const SALT_ROUNDS = 12;

const safeUserSelect = {
  id: true,
  name: true,
  email: true,
  phone: true,
  role: true,
  status: true,
  avatar: true,
  emailVerifiedAt: true,
  phoneVerifiedAt: true,
  createdAt: true,
  updatedAt: true,
  _count: {
    select: {
      orders: true,
      addresses: true,
    },
  },
} as const;

export const listUsersAdmin = async (query: ListUsersQuery) => {
  const { page, limit, skip } = parsePagination(query.page, query.limit, 20, 100);

  const where: Prisma.UserWhereInput = {
    ...(query.role && { role: query.role }),
    ...(query.status && { status: query.status }),
    ...(query.search && {
      OR: [
        { name: { contains: query.search, mode: "insensitive" } },
        { email: { contains: query.search, mode: "insensitive" } },
        { phone: { contains: query.search, mode: "insensitive" } },
      ],
    }),
  };

  const [users, total] = await Promise.all([
    prisma.user.findMany({
      where,
      select: safeUserSelect,
      orderBy: { createdAt: "desc" },
      skip,
      take: limit,
    }),
    prisma.user.count({ where }),
  ]);

  return {
    items: users,
    meta: buildPaginationMeta(page, limit, total),
  };
};

export const getUserAdmin = async (id: string) => {
  const [user, spendAggregate, addresses, recentOrders] = await Promise.all([
    prisma.user.findUnique({
      where: { id },
      select: safeUserSelect,
    }),
    prisma.order.aggregate({
      where: {
        userId: id,
        status: {
          notIn: [OrderStatus.CANCELLED, OrderStatus.REFUNDED],
        },
      },
      _sum: {
        totalAmount: true,
      },
      _count: {
        id: true,
      },
    }),
    prisma.address.findMany({
      where: { userId: id },
      orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }],
    }),
    prisma.order.findMany({
      where: { userId: id },
      select: {
        id: true,
        orderNumber: true,
        status: true,
        totalAmount: true,
        currency: true,
        deliveryZone: true,
        createdAt: true,
        payment: {
          select: {
            method: true,
            status: true,
          },
        },
      },
      orderBy: { createdAt: "desc" },
      take: 10,
    }),
  ]);

  if (!user) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "User not found.");
  }

  return {
    user: {
      ...user,
      stats: {
        activeOrderCount: spendAggregate._count.id,
        totalSpent: (
          spendAggregate._sum.totalAmount ?? new Prisma.Decimal(0)
        ).toFixed(2),
      },
      addresses,
      recentOrders: recentOrders.map((o) => ({
        ...o,
        totalAmount: o.totalAmount.toFixed(2),
      })),
    },
  };
};

export const updateUserStatusAdmin = async (
  id: string,
  status: UserStatus,
  actorId: string,
) => {
  if (id === actorId) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "You cannot change your own account status.",
    );
  }

  const updatedUser = await prisma.$transaction(async (tx) => {
    const existing = await tx.user.findUnique({
      where: { id },
      select: { id: true },
    });

    if (!existing) {
      throw new ApiError(HTTP_STATUS.NOT_FOUND, "User not found.");
    }

    const updated = await tx.user.update({
      where: { id },
      data: {
        status,
        ...(status !== UserStatus.ACTIVE && {
          tokenVersion: { increment: 1 },
        }),
      },
      select: safeUserSelect,
    });

    // Immediately invalidate refresh sessions when blocking or deactivating
    if (status !== UserStatus.ACTIVE) {
      await tx.refreshToken.updateMany({
        where: { userId: id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }

    return updated;
  });

  if (updatedUser.status === UserStatus.BLOCKED) {
    publishRealtimeNotification({
      type: "RISK_ALERT",
      severity: "danger",
      title: "Customer Account Blocked",
      message: `${updatedUser.name} (${updatedUser.email}) was blocked & sessions revoked.`,
      href: "/admin/customers",
    });
  }

  return updatedUser;
};

export const updateUserRoleAdmin = async (
  id: string,
  role: UserRole,
  actorId: string,
) => {
  if (id === actorId) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "You cannot change your own role.",
    );
  }

  const updatedUser = await prisma.$transaction(async (tx) => {
    const existing = await tx.user.findUnique({
      where: { id },
      select: { id: true },
    });

    if (!existing) {
      throw new ApiError(HTTP_STATUS.NOT_FOUND, "User not found.");
    }

    const updated = await tx.user.update({
      where: { id },
      data: {
        role,
        tokenVersion: { increment: 1 },
      },
      select: safeUserSelect,
    });

    await tx.refreshToken.updateMany({
      where: { userId: id, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    return updated;
  });

  return updatedUser;
};

export const createStaffUserAdmin = async (input: CreateStaffInput) => {
  const emailExists = await prisma.user.findUnique({
    where: { email: input.email },
    select: { id: true },
  });

  if (emailExists) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "An account with this email already exists.",
    );
  }

  const phoneExists = await prisma.user.findUnique({
    where: { phone: input.phone },
    select: { id: true },
  });
  if (phoneExists) {
    throw new ApiError(
      HTTP_STATUS.CONFLICT,
      "An account with this phone number already exists.",
    );
  }

  const passwordHash = await bcrypt.hash(input.password, SALT_ROUNDS);

  return prisma.user.create({
    data: {
      name: input.name,
      email: input.email,
      phone: input.phone,
      password: passwordHash,
      role: input.role,
      status: UserStatus.ACTIVE,
      emailVerifiedAt: new Date(),
    },
    select: safeUserSelect,
  });
};

export type CustomerSegmentKey = "VIP" | "LOYAL" | "NEW" | "AT_RISK";

interface SegmentedCustomerRecord {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  status: UserStatus;
  segment: CustomerSegmentKey;
  orderCount: number;
  totalSpent: string;
  lastOrderAt: Date;
  daysSinceLastOrder: number;
}

const buildCustomerSegmentsDataset = async (search?: string) => {
  const users = await prisma.user.findMany({
    where: {
      role: UserRole.USER,
      status: { not: UserStatus.BLOCKED },
      orders: {
        some: {
          status: {
            notIn: [
              OrderStatus.CANCELLED,
              OrderStatus.REFUNDED,
              OrderStatus.RETURNED,
            ],
          },
        },
      },
      ...(search && {
        OR: [
          { name: { contains: search, mode: "insensitive" } },
          { email: { contains: search, mode: "insensitive" } },
          { phone: { contains: search, mode: "insensitive" } },
        ],
      }),
    },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      status: true,
      orders: {
        where: {
          status: {
            notIn: [
              OrderStatus.CANCELLED,
              OrderStatus.REFUNDED,
              OrderStatus.RETURNED,
            ],
          },
        },
        select: {
          totalAmount: true,
          createdAt: true,
        },
        orderBy: { createdAt: "desc" },
      },
    },
  });

  const nowMs = Date.now();
  const counts = {
    ALL: 0,
    VIP: 0,
    LOYAL: 0,
    NEW: 0,
    AT_RISK: 0,
  };

  const rows: SegmentedCustomerRecord[] = [];
  for (const user of users) {
    if (user.orders.length === 0) continue;
    const orderCount = user.orders.length;
    const totalSpentDec = user.orders.reduce(
      (sum, o) => sum.add(o.totalAmount),
      new Prisma.Decimal(0),
    );
    const totalSpentNum = Number(totalSpentDec);
    const lastOrderAt = user.orders[0].createdAt;
    const daysSinceLastOrder = Math.max(
      0,
      Math.floor((nowMs - lastOrderAt.getTime()) / 86_400_000),
    );

    let segment: CustomerSegmentKey;
    if (daysSinceLastOrder >= 45) {
      segment = "AT_RISK";
    } else if (totalSpentNum >= 10000 || orderCount >= 4) {
      segment = "VIP";
    } else if (orderCount >= 2) {
      segment = "LOYAL";
    } else {
      segment = "NEW";
    }

    counts.ALL += 1;
    counts[segment] += 1;

    rows.push({
      id: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      status: user.status,
      segment,
      orderCount,
      totalSpent: totalSpentDec.toFixed(2),
      lastOrderAt,
      daysSinceLastOrder,
    });
  }

  rows.sort((a, b) => Number(b.totalSpent) - Number(a.totalSpent));
  return { rows, counts };
};

export const listCustomerSegmentsAdmin = async (
  query: CustomerSegmentsQuery,
) => {
  const { page, limit, skip } = parsePagination(query.page, query.limit, 20, 100);
  const { rows, counts } = await buildCustomerSegmentsDataset(query.search);

  const filtered =
    query.segment === "ALL"
      ? rows
      : rows.filter((r) => r.segment === query.segment);

  const paginated = filtered.slice(skip, skip + limit);
  return {
    items: paginated,
    summary: counts,
    meta: buildPaginationMeta(page, limit, filtered.length),
  };
};

const escapeCsvCell = (value: string | number | null | undefined): string => {
  const raw = value === null || value === undefined ? "" : String(value);
  const sanitized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${sanitized.replace(/"/g, '""')}"`;
};

export const exportCustomerSegmentsCsvAdmin = async (
  query: CustomerSegmentsQuery,
): Promise<string> => {
  const { rows } = await buildCustomerSegmentsDataset(query.search);
  const filtered =
    query.segment === "ALL"
      ? rows
      : rows.filter((r) => r.segment === query.segment);

  const header = [
    "Name",
    "Email",
    "Phone",
    "Segment",
    "Orders",
    "Total Spent (BDT)",
    "Last Order Date",
    "Days Inactive",
  ].join(",");

  const bodyLines = filtered.slice(0, 5000).map((r) =>
    [
      escapeCsvCell(r.name),
      escapeCsvCell(r.email),
      escapeCsvCell(r.phone ?? ""),
      escapeCsvCell(r.segment),
      escapeCsvCell(r.orderCount),
      escapeCsvCell(r.totalSpent),
      escapeCsvCell(r.lastOrderAt.toISOString().slice(0, 10)),
      escapeCsvCell(r.daysSinceLastOrder),
    ].join(","),
  );

  return [header, ...bodyLines].join("\n");
};
