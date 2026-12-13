import { z } from "zod";

export const financialAnalyticsQuerySchema = z.object({
  query: z.object({
    range: z.enum(["7d", "30d", "90d", "all"]).optional(),
    from: z.string().trim().optional(),
    to: z.string().trim().optional(),
  }),
});

export type FinancialAnalyticsQuery = z.infer<
  typeof financialAnalyticsQuerySchema
>["query"];
