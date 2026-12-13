import { z } from "zod";

const flashSaleItemInputSchema = z.object({
  variantId: z.uuid("Invalid variant ID"),
  salePrice: z.coerce
    .number()
    .positive("Flash sale price must be greater than 0"),
  maxQtyPerOrder: z.coerce
    .number()
    .int()
    .positive()
    .max(100)
    .nullable()
    .optional(),
  stockCap: z.coerce
    .number()
    .int()
    .positive()
    .max(100000)
    .nullable()
    .optional(),
});

const dateInput = z
  .string()
  .trim()
  .transform((val, ctx) => {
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

export const listFlashSalesSchema = z.object({
  query: z.object({
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    status: z.enum(["ALL", "LIVE", "SCHEDULED", "ENDED", "PAUSED"]).optional(),
    search: z.string().trim().max(120).optional(),
  }),
});

export type ListFlashSalesQuery = z.infer<typeof listFlashSalesSchema>["query"];

export const flashSaleIdParamSchema = z.object({
  params: z.object({
    id: z.uuid("Invalid flash sale ID"),
  }),
});

export const createFlashSaleSchema = z.object({
  body: z
    .object({
      name: z.string().trim().min(2, "Campaign name is required").max(160),
      slug: z
        .string()
        .trim()
        .min(2)
        .max(180)
        .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Slug must be lowercase kebab-case")
        .optional(),
      description: z.string().trim().max(1000).nullable().optional(),
      bannerText: z.string().trim().max(240).nullable().optional(),
      startsAt: dateInput,
      endsAt: dateInput,
      isActive: z.boolean().optional(),
      items: z
        .array(flashSaleItemInputSchema)
        .min(1, "Add at least one variant to the flash sale")
        .max(100),
    })
    .refine((data) => data.endsAt > data.startsAt, {
      message: "End time must be after start time.",
      path: ["endsAt"],
    }),
});

export type CreateFlashSaleInput = z.infer<
  typeof createFlashSaleSchema
>["body"];

export const updateFlashSaleSchema = z.object({
  params: z.object({
    id: z.uuid("Invalid flash sale ID"),
  }),
  body: z
    .object({
      name: z.string().trim().min(2).max(160).optional(),
      description: z.string().trim().max(1000).nullable().optional(),
      bannerText: z.string().trim().max(240).nullable().optional(),
      startsAt: dateInput.optional(),
      endsAt: dateInput.optional(),
      isActive: z.boolean().optional(),
      items: z.array(flashSaleItemInputSchema).min(1).max(100).optional(),
    })
    .refine(
      (data) => {
        if (data.startsAt && data.endsAt) {
          return data.endsAt > data.startsAt;
        }
        return true;
      },
      {
        message: "End time must be after start time.",
        path: ["endsAt"],
      },
    ),
});

export type UpdateFlashSaleInput = z.infer<
  typeof updateFlashSaleSchema
>["body"];
