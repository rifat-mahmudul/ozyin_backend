import { z } from "zod";
import { ExpenseCategory } from "../../generated/prisma/client.js";

const optionalDate = z
  .string()
  .trim()
  .optional()
  .transform((val, ctx) => {
    if (!val) return undefined;
    const parsed = new Date(val);
    if (Number.isNaN(parsed.getTime())) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Invalid date/time format.",
      });
      return z.NEVER;
    }
    return parsed;
  });

export const listExpensesSchema = z.object({
  query: z.object({
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    category: z.enum(ExpenseCategory).optional(),
    from: z.string().trim().optional(),
    to: z.string().trim().optional(),
    search: z.string().trim().max(120).optional(),
  }),
});

export type ListExpensesQuery = z.infer<typeof listExpensesSchema>["query"];

export const expenseIdParamSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid expense ID"),
  }),
});

export const createExpenseSchema = z.object({
  body: z.object({
    title: z.string().trim().min(2, "Title is required").max(160),
    category: z.enum(ExpenseCategory),
    amount: z.coerce
      .number()
      .positive("Amount must be greater than zero")
      .max(100000000),
    incurredAt: optionalDate,
    note: z.string().trim().max(500).nullable().optional(),
  }),
});

export type CreateExpenseInput = z.infer<typeof createExpenseSchema>["body"];

export const updateExpenseSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid expense ID"),
  }),
  body: z
    .object({
      title: z.string().trim().min(2).max(160).optional(),
      category: z.enum(ExpenseCategory).optional(),
      amount: z.coerce.number().positive().max(100000000).optional(),
      incurredAt: optionalDate,
      note: z.string().trim().max(500).nullable().optional(),
    })
    .refine((d) => Object.keys(d).length > 0, {
      message: "At least one field is required to update",
    }),
});

export type UpdateExpenseInput = z.infer<typeof updateExpenseSchema>["body"];
