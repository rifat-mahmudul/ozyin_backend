import { z } from "zod";
import { SLUG_REGEX } from "../../utils/slug.js";

const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(2, "Slug must be at least 2 characters")
  .max(120, "Slug cannot exceed 120 characters")
  .regex(
    SLUG_REGEX,
    "Slug must contain only lowercase letters, numbers, and hyphens",
  );

export const createBrandSchema = z.object({
  body: z.object({
    name: z
      .string()
      .trim()
      .min(2, "Brand name must be at least 2 characters")
      .max(100, "Brand name cannot exceed 100 characters"),
    slug: slugSchema.optional(),
    description: z
      .string()
      .trim()
      .max(1000, "Description cannot exceed 1000 characters")
      .optional(),
    logo: z
      .url({ protocol: /^https?$/, error: "Logo must be an http/https URL" })
      .optional(),
    logoPublicId: z.string().trim().max(255).optional(),
    isActive: z.boolean().optional(),
  }),
});

export type CreateBrandInput = z.infer<typeof createBrandSchema>["body"];

export const updateBrandSchema = z.object({
  params: z.object({
    id: z.uuid("Invalid brand ID"),
  }),
  body: z
    .object({
      name: z
        .string()
        .trim()
        .min(2, "Brand name must be at least 2 characters")
        .max(100, "Brand name cannot exceed 100 characters")
        .optional(),
      slug: slugSchema.optional(),
      description: z
        .string()
        .trim()
        .max(1000, "Description cannot exceed 1000 characters")
        .nullable()
        .optional(),
      logo: z
        .url({ protocol: /^https?$/, error: "Logo must be an http/https URL" })
        .nullable()
        .optional(),
      logoPublicId: z.string().trim().max(255).nullable().optional(),
      isActive: z.boolean().optional(),
    })
    .refine((data) => Object.keys(data).length > 0, {
      message: "At least one field is required to update",
    }),
});

export type UpdateBrandInput = z.infer<typeof updateBrandSchema>["body"];

export const listBrandsSchema = z.object({
  query: z.object({
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    search: z.string().trim().max(100).optional(),
    includeInactive: z
      .enum(["true", "false"])
      .transform((v) => v === "true")
      .optional(),
  }),
});

export type ListBrandsQuery = z.infer<typeof listBrandsSchema>["query"];

export const brandIdParamSchema = z.object({
  params: z.object({
    id: z.uuid("Invalid brand ID"),
  }),
});

export const brandIdentifierParamSchema = z.object({
  params: z.object({
    identifier: z.string().trim().min(1, "Brand identifier is required"),
  }),
});
