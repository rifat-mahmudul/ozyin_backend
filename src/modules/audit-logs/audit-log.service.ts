import { Request } from "express";
import { Prisma, UserRole } from "../../generated/prisma/client.js";
import { logger } from "../../lib/logger.js";
import { prisma } from "../../lib/prisma.js";
import { buildPaginationMeta, parsePagination } from "../../utils/pagination.js";
import { ListAuditLogsQuery } from "./audit-log.validation.js";

export interface AuditActor {
  id?: string | null;
  email?: string | null;
  role?: UserRole | null;
}

export interface RecordAuditLogInput {
  actor?: AuditActor | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  summary: string;
  metadata?: Record<string, unknown>;
  ipAddress?: string | null;
}

export const extractActorFromRequest = (req: Request): AuditActor | null => {
  if (!req.user) return null;
  return {
    id: req.user.id,
    email: req.user.email,
    role: req.user.role,
  };
};

export const extractIpFromRequest = (req: Request): string | null =>
  req.ip || req.socket.remoteAddress || null;

/**
 * Persists a staff/system audit log entry without interrupting caller transactions.
 */
export const recordAuditLog = async (
  input: RecordAuditLogInput,
): Promise<void> => {
  try {
    await prisma.auditLog.create({
      data: {
        actorId: input.actor?.id ?? null,
        actorEmail: input.actor?.email ?? null,
        actorRole: input.actor?.role ?? null,
        action: input.action,
        entityType: input.entityType,
        entityId: input.entityId ?? null,
        summary: input.summary,
        ...(input.metadata !== undefined && {
          metadata: input.metadata as Prisma.InputJsonValue,
        }),
        ipAddress: input.ipAddress ?? null,
      },
    });
  } catch (error) {
    logger.warn(
      { err: error, action: input.action, entityType: input.entityType },
      "Failed to persist audit log entry",
    );
  }
};

export const listAuditLogsAdmin = async (query: ListAuditLogsQuery) => {
  const { page, limit, skip } = parsePagination(query.page, query.limit);

  const createdAtFilter: Prisma.DateTimeFilter = {};
  if (query.from) {
    const parsedFrom = new Date(query.from);
    if (!Number.isNaN(parsedFrom.getTime())) {
      createdAtFilter.gte = parsedFrom;
    }
  }
  if (query.to) {
    const parsedTo = new Date(query.to);
    if (!Number.isNaN(parsedTo.getTime())) {
      createdAtFilter.lte = parsedTo;
    }
  }

  const where: Prisma.AuditLogWhereInput = {
    ...(query.actorId && { actorId: query.actorId }),
    ...(query.action && { action: query.action }),
    ...(query.entityType && { entityType: query.entityType }),
    ...(Object.keys(createdAtFilter).length > 0 && {
      createdAt: createdAtFilter,
    }),
    ...(query.search && {
      OR: [
        { summary: { contains: query.search, mode: "insensitive" } },
        { action: { contains: query.search, mode: "insensitive" } },
        { actorEmail: { contains: query.search, mode: "insensitive" } },
        { entityId: { contains: query.search, mode: "insensitive" } },
      ],
    }),
  };

  const [total, rows] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({
      where,
      skip,
      take: limit,
      orderBy: { createdAt: "desc" },
      include: {
        actor: {
          select: {
            id: true,
            name: true,
            email: true,
            role: true,
          },
        },
      },
    }),
  ]);

  return {
    items: rows,
    meta: buildPaginationMeta(page, limit, total),
  };
};
