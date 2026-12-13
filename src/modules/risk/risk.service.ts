import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import {
  OrderStatus,
  PaymentMethod,
  PhoneBlockMode,
  Prisma,
} from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/ApiError.js";
import { buildPaginationMeta, parsePagination } from "../../utils/pagination.js";
import { normalizeBangladeshPhone } from "../../utils/phone.js";
import {
  AuditActor,
  recordAuditLog,
} from "../audit-logs/audit-log.service.js";
import {
  ListBlockedPhonesQuery,
  UpsertBlockedPhoneInput,
} from "./risk.validation.js";
import { publishRealtimeNotification } from "../notifications/realtime-notification.service.js";

export type CustomerRiskLevel =
  | "BLACKLISTED"
  | "HIGH_RISK"
  | "MEDIUM_RISK"
  | "LOW_RISK"
  | "NEW";

export interface PhoneRiskSummary {
  phone: string;
  totalOrders: number;
  deliveredCount: number;
  returnedCount: number;
  cancelledCount: number;
  returnRatePercent: number;
  blockId: string | null;
  blockMode: PhoneBlockMode | null;
  blockReason: string | null;
  riskLevel: CustomerRiskLevel;
}

const resolveRiskLevel = (stats: {
  totalOrders: number;
  returnedCount: number;
  cancelledCount: number;
  returnRatePercent: number;
  blockMode: PhoneBlockMode | null;
}): CustomerRiskLevel => {
  if (stats.blockMode === PhoneBlockMode.BLOCKED) return "BLACKLISTED";
  if (
    stats.blockMode === PhoneBlockMode.ADVANCE_ONLY ||
    stats.returnedCount >= 2 ||
    (stats.totalOrders >= 3 && stats.returnRatePercent >= 50)
  ) {
    return "HIGH_RISK";
  }
  if (stats.returnedCount === 1 || stats.cancelledCount >= 2) {
    return "MEDIUM_RISK";
  }
  if (stats.totalOrders === 0) return "NEW";
  return "LOW_RISK";
};

/**
 * Batch-computes COD risk & historical return counts for a list of customer phone numbers.
 */
export const computePhoneRiskSnapshots = async (
  rawPhones: string[],
): Promise<Map<string, PhoneRiskSummary>> => {
  const normalizedSet = new Set<string>();
  const rawLookup = new Set<string>();

  for (const raw of rawPhones) {
    if (!raw) continue;
    rawLookup.add(raw);
    const normalized = normalizeBangladeshPhone(raw);
    if (normalized) normalizedSet.add(normalized);
    else normalizedSet.add(raw);
  }

  const allTargets = Array.from(new Set([...normalizedSet, ...rawLookup]));
  const result = new Map<string, PhoneRiskSummary>();

  if (allTargets.length === 0) {
    return result;
  }

  const [orderGroups, blockedRows] = await Promise.all([
    prisma.order.groupBy({
      by: ["customerPhone", "status"],
      where: { customerPhone: { in: allTargets } },
      _count: { _all: true },
    }),
    prisma.blockedPhone.findMany({
      where: { phone: { in: Array.from(normalizedSet) } },
    }),
  ]);

  const blockByPhone = new Map(blockedRows.map((row) => [row.phone, row]));
  const counters = new Map<
    string,
    { total: number; delivered: number; returned: number; cancelled: number }
  >();

  for (const group of orderGroups) {
    const key = normalizeBangladeshPhone(group.customerPhone) ?? group.customerPhone;
    const entry = counters.get(key) ?? {
      total: 0,
      delivered: 0,
      returned: 0,
      cancelled: 0,
    };
    const count = group._count._all;
    entry.total += count;
    if (group.status === OrderStatus.DELIVERED) entry.delivered += count;
    if (
      group.status === OrderStatus.RETURNED ||
      group.status === OrderStatus.RETURN_REQUESTED
    ) {
      entry.returned += count;
    }
    if (group.status === OrderStatus.CANCELLED) entry.cancelled += count;
    counters.set(key, entry);
  }

  for (const phoneKey of normalizedSet) {
    const counts = counters.get(phoneKey) ?? {
      total: 0,
      delivered: 0,
      returned: 0,
      cancelled: 0,
    };
    const block = blockByPhone.get(phoneKey) ?? null;
    const returnRatePercent =
      counts.total > 0
        ? Math.round(((counts.returned / counts.total) * 100 + Number.EPSILON) * 10) /
          10
        : 0;

    result.set(phoneKey, {
      phone: phoneKey,
      totalOrders: counts.total,
      deliveredCount: counts.delivered,
      returnedCount: counts.returned,
      cancelledCount: counts.cancelled,
      returnRatePercent,
      blockId: block?.id ?? null,
      blockMode: block?.mode ?? null,
      blockReason: block?.reason ?? null,
      riskLevel: resolveRiskLevel({
        totalOrders: counts.total,
        returnedCount: counts.returned,
        cancelledCount: counts.cancelled,
        returnRatePercent,
        blockMode: block?.mode ?? null,
      }),
    });
  }

  return result;
};

export const checkCheckoutPhoneRisk = async (
  rawPhone: string,
  paymentMethod: PaymentMethod,
): Promise<void> => {
  const phone = normalizeBangladeshPhone(rawPhone);
  if (!phone) return;

  const blocked = await prisma.blockedPhone.findUnique({
    where: { phone },
  });

  if (!blocked) return;

  if (blocked.mode === PhoneBlockMode.BLOCKED) {
    publishRealtimeNotification({
      type: "RISK_ALERT",
      severity: "danger",
      title: "Blocked Phone Checkout Stopped",
      message: `Checkout blocked for blacklisted number ${phone} (${blocked.reason}).`,
      href: "/admin/risk",
    });
    throw new ApiError(
      HTTP_STATUS.FORBIDDEN,
      "Orders from this phone number are restricted due to prior return or fraud activity. Please contact OZYIN Support.",
    );
  }

  if (
    blocked.mode === PhoneBlockMode.ADVANCE_ONLY &&
    paymentMethod === PaymentMethod.COD
  ) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Cash on Delivery is unavailable for this phone number. Please place this order using advance bKash or Nagad payment.",
    );
  }
};

export const listBlockedPhonesAdmin = async (query: ListBlockedPhonesQuery) => {
  const { page, limit, skip } = parsePagination(query.page, query.limit);

  const where: Prisma.BlockedPhoneWhereInput = {
    ...(query.mode && { mode: query.mode }),
    ...(query.search && {
      OR: [
        { phone: { contains: query.search, mode: "insensitive" } },
        { reason: { contains: query.search, mode: "insensitive" } },
      ],
    }),
  };

  const [total, rows] = await Promise.all([
    prisma.blockedPhone.count({ where }),
    prisma.blockedPhone.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: "desc" },
      include: {
        blockedBy: {
          select: { id: true, name: true, email: true },
        },
      },
    }),
  ]);

  const riskSnapshots = await computePhoneRiskSnapshots(
    rows.map((r) => r.phone),
  );

  return {
    items: rows.map((row) => ({
      ...row,
      orderStats: riskSnapshots.get(row.phone) ?? null,
    })),
    meta: buildPaginationMeta(page, limit, total),
  };
};

export const upsertBlockedPhoneAdmin = async (
  input: UpsertBlockedPhoneInput,
  actor?: AuditActor | null,
  ipAddress?: string | null,
) => {
  const record = await prisma.blockedPhone.upsert({
    where: { phone: input.phone },
    update: {
      mode: input.mode,
      reason: input.reason,
      blockedById: actor?.id ?? null,
    },
    create: {
      phone: input.phone,
      mode: input.mode,
      reason: input.reason,
      blockedById: actor?.id ?? null,
    },
    include: {
      blockedBy: {
        select: { id: true, name: true, email: true },
      },
    },
  });

  await recordAuditLog({
    actor,
    action: "PHONE_BLACKLISTED",
    entityType: "BlockedPhone",
    entityId: record.id,
    summary: `${input.mode === PhoneBlockMode.BLOCKED ? "Blocked" : "Restricted COD for"} ${record.phone}: ${record.reason}`,
    metadata: { phone: record.phone, mode: record.mode, reason: record.reason },
    ipAddress,
  });

  publishRealtimeNotification({
    type: "RISK_ALERT",
    severity: input.mode === PhoneBlockMode.BLOCKED ? "danger" : "warning",
    title:
      input.mode === PhoneBlockMode.BLOCKED
        ? "Phone Number Blacklisted"
        : "Phone Restricted to Advance Pay",
    message: `${record.phone}: ${record.reason}`,
    href: "/admin/risk",
  });

  return record;
};

export const deleteBlockedPhoneAdmin = async (
  id: string,
  actor?: AuditActor | null,
  ipAddress?: string | null,
) => {
  const existing = await prisma.blockedPhone.findUnique({ where: { id } });
  if (!existing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Blocked phone entry not found.");
  }

  await prisma.blockedPhone.delete({ where: { id } });

  await recordAuditLog({
    actor,
    action: "PHONE_UNBLOCKED",
    entityType: "BlockedPhone",
    entityId: existing.id,
    summary: `Removed ${existing.phone} from COD/order blocklist`,
    metadata: { phone: existing.phone, previousMode: existing.mode },
    ipAddress,
  });
};
