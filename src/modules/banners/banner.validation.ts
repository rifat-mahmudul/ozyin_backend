import { z } from "zod";
import { BannerSlot } from "../../generated/prisma/client.js";

const httpUrlSchema = z
  .string()
  .trim()
  .url("Banner image must be a valid URL.")
  .max(500)
  .refine(
    (v) => v.startsWith("https://") || v.startsWith("http://"),
    "Only HTTP or HTTPS URLs are permitted.",
  );

export const listBannersSchema = z.object({
  query: z.object({
    slot: z.nativeEnum(BannerSlot).optional(),
    isActive: z.enum(["true", "false"]).optional(),
  }),
});

export type ListBannersQuery = z.infer<typeof listBannersSchema>["query"];

export const bannerIdParamSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid banner ID."),
  }),
});

export const createBannerSchema = z.object({
  body: z.object({
    slot: z.nativeEnum(BannerSlot).default(BannerSlot.MAIN),
    title: z.string().trim().max(140).nullable().optional(),
    imageUrl: httpUrlSchema,
    imagePublicId: z.string().trim().max(255).nullable().optional(),
    productId: z.string().uuid("Select a valid target product."),
    sortOrder: z.coerce.number().int().min(0).max(999).default(0),
    isActive: z.boolean().default(true),
  }),
});

export type CreateBannerInput = z.infer<typeof createBannerSchema>["body"];

export const updateBannerSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid banner ID."),
  }),
  body: z
    .object({
      slot: z.nativeEnum(BannerSlot).optional(),
      title: z.string().trim().max(140).nullable().optional(),
      imageUrl: httpUrlSchema.optional(),
      imagePublicId: z.string().trim().max(255).nullable().optional(),
      productId: z.string().uuid("Select a valid target product.").optional(),
      sortOrder: z.coerce.number().int().min(0).max(999).optional(),
      isActive: z.boolean().optional(),
    })
    .refine((obj) => Object.keys(obj).length > 0, {
      message: "At least one field must be provided to update the banner.",
    }),
});

export type UpdateBannerInput = z.infer<typeof updateBannerSchema>["body"];
