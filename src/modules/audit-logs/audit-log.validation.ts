import { z } from "zod";

export const listAuditLogsSchema = z.object({
  query: z.object({
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    actorId: z.string().uuid().optional(),
    action: z.string().trim().max(80).optional(),
    entityType: z.string().trim().max(60).optional(),
    search: z.string().trim().max(120).optional(),
    from: z.string().trim().optional(),
    to: z.string().trim().optional(),
  }),
});

export type ListAuditLogsQuery = z.infer<typeof listAuditLogsSchema>["query"];
