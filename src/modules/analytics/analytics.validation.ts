import { z } from "zod";

export const financialAnalyticsQuerySchema = z.object({
  query: z.object({
    range: z.enum(["7d", "30d", "90d", "month", "all"]).optional(),
    month: z
      .string()
      .trim()
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Month must be in YYYY-MM format")
      .optional(),
    from: z.string().trim().optional(),
    to: z.string().trim().optional(),
  }),
});

export type FinancialAnalyticsQuery = z.infer<
  typeof financialAnalyticsQuerySchema
>["query"];
