import { z } from "zod";
import { SLUG_REGEX } from "../../utils/slug.js";

const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(2, "Slug must be at least 2 characters")
  .max(120, "Slug cannot exceed 120 characters")
  .regex(SLUG_REGEX, "Slug must contain only lowercase letters, numbers, and hyphens");

export const createCategorySchema = z.object({
  body: z.object({
    name: z
      .string()
      .trim()
      .min(2, "Category name must be at least 2 characters")
      .max(100, "Category name cannot exceed 100 characters"),
    slug: slugSchema.optional(),
    description: z
      .string()
      .trim()
      .max(1000, "Description cannot exceed 1000 characters")
      .optional(),
    image: z
      .url({ protocol: /^https?$/, error: "Image must be an http/https URL" })
      .optional(),
    imagePublicId: z.string().trim().max(255).optional(),
    parentId: z.uuid("Invalid parent category ID").nullable().optional(),
    sortOrder: z.coerce.number().int().min(0).max(10000).optional(),
    isActive: z.boolean().optional(),
    metaTitle: z.string().trim().max(160).nullable().optional(),
    metaDescription: z.string().trim().max(320).nullable().optional(),
  }),
});

export type CreateCategoryInput = z.infer<typeof createCategorySchema>["body"];

export const updateCategorySchema = z.object({
  params: z.object({
    id: z.uuid("Invalid category ID"),
  }),
  body: z
    .object({
      name: z
        .string()
        .trim()
        .min(2, "Category name must be at least 2 characters")
        .max(100, "Category name cannot exceed 100 characters")
        .optional(),
      slug: slugSchema.optional(),
      description: z
        .string()
        .trim()
        .max(1000, "Description cannot exceed 1000 characters")
        .nullable()
        .optional(),
      image: z
        .url({ protocol: /^https?$/, error: "Image must be an http/https URL" })
        .nullable()
        .optional(),
      imagePublicId: z.string().trim().max(255).nullable().optional(),
      parentId: z.uuid("Invalid parent category ID").nullable().optional(),
      sortOrder: z.coerce.number().int().min(0).max(10000).optional(),
      isActive: z.boolean().optional(),
      metaTitle: z.string().trim().max(160).nullable().optional(),
      metaDescription: z.string().trim().max(320).nullable().optional(),
    })
    .refine((data) => Object.keys(data).length > 0, {
      message: "At least one field is required to update",
    }),
});

export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>["body"];

export const listCategoriesSchema = z.object({
  query: z.object({
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    search: z.string().trim().max(100).optional(),
    parentId: z
      .union([z.uuid("Invalid parent category ID"), z.literal("null")])
      .optional(),
    includeInactive: z
      .enum(["true", "false"])
      .transform((v) => v === "true")
      .optional(),
  }),
});

export type ListCategoriesQuery = z.infer<typeof listCategoriesSchema>["query"];

export const categoryIdParamSchema = z.object({
  params: z.object({
    id: z.uuid("Invalid category ID"),
  }),
});

export const categoryIdentifierParamSchema = z.object({
  params: z.object({
    identifier: z.string().trim().min(1, "Category identifier is required"),
  }),
});
