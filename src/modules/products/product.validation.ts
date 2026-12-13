import { z } from "zod";
import {
  FulfillmentType,
  Prisma,
  ProductStatus,
} from "../../generated/prisma/client.js";
import { SLUG_REGEX } from "../../utils/slug.js";

const DECIMAL_PRICE_REGEX = /^\d{1,10}(?:\.\d{1,2})?$/;

const moneySchema = z
  .union([z.string(), z.number()])
  .transform((val, ctx) => {
    const str = typeof val === "number" ? String(val) : val.trim();
    if (
      typeof val === "number" &&
      (!Number.isFinite(val) || val < 0)
    ) {
      ctx.addIssue({
        code: "custom",
        message: "Price must be a valid non-negative number",
      });
      return z.NEVER;
    }
    if (!DECIMAL_PRICE_REGEX.test(str)) {
      ctx.addIssue({
        code: "custom",
        message: "Price must be a non-negative amount with up to 2 decimal places",
      });
      return z.NEVER;
    }
    return new Prisma.Decimal(str).toFixed(2);
  });

const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(2, "Slug must be at least 2 characters")
  .max(160, "Slug cannot exceed 160 characters")
  .regex(
    SLUG_REGEX,
    "Slug must contain only lowercase letters, numbers, and hyphens",
  );

const variantAttributesSchema = z
  .record(
    z.string().trim().min(1).max(60),
    z.union([z.string().trim().max(120), z.number(), z.boolean()]),
  )
  .optional();

const initialInventorySchema = z.object({
  quantity: z.coerce.number().int().min(0).default(0),
  lowStockThreshold: z.coerce.number().int().min(0).default(5),
  trackInventory: z.boolean().default(true),
  allowBackorder: z.boolean().default(false),
});

export const variantInputSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Variant name is required")
      .max(120, "Variant name cannot exceed 120 characters"),
    sku: z
      .string()
      .trim()
      .min(2, "SKU must be at least 2 characters")
      .max(64, "SKU cannot exceed 64 characters")
      .transform((v) => v.toUpperCase()),
    barcode: z.string().trim().min(2).max(64).optional(),
    price: moneySchema,
    compareAtPrice: moneySchema.optional(),
    costPrice: moneySchema.optional(),
    attributes: variantAttributesSchema,
    image: z
      .url({ protocol: /^https?$/, error: "Variant image must be an http/https URL" })
      .optional(),
    isDefault: z.boolean().optional(),
    isActive: z.boolean().optional(),
    inventory: initialInventorySchema.optional(),
  })
  .superRefine((data, ctx) => {
    if (
      data.compareAtPrice !== undefined &&
      new Prisma.Decimal(data.compareAtPrice).lt(data.price)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["compareAtPrice"],
        message: "compareAtPrice must be greater than or equal to selling price",
      });
    }
  });

export type VariantInput = z.infer<typeof variantInputSchema>;

export const productImageInputSchema = z.object({
  url: z.url({ protocol: /^https?$/, error: "Media URL must be an http/https URL" }),
  publicId: z.string().trim().max(255).optional(),
  mediaType: z.enum(["IMAGE", "VIDEO"]).default("IMAGE"),
  thumbnailUrl: z
    .url({ protocol: /^https?$/, error: "Thumbnail URL must be an http/https URL" })
    .optional(),
  altText: z.string().trim().max(200).optional(),
  sortOrder: z.coerce.number().int().min(0).max(1000).optional(),
  isPrimary: z.boolean().optional(),
});

export type ProductImageInput = z.infer<typeof productImageInputSchema>;

export const createProductSchema = z.object({
  body: z.object({
    name: z
      .string()
      .trim()
      .min(2, "Product name must be at least 2 characters")
      .max(180, "Product name cannot exceed 180 characters"),
    slug: slugSchema.optional(),
    shortDescription: z.string().trim().max(500).optional(),
    description: z.string().trim().max(15000).optional(),
    status: z.enum(ProductStatus).default(ProductStatus.DRAFT),
    fulfillmentType: z.enum(FulfillmentType).default(FulfillmentType.SUPPLIER),
    isFeatured: z.boolean().default(false),
    metaTitle: z.string().trim().max(160).nullable().optional(),
    metaDescription: z.string().trim().max(320).nullable().optional(),
    metaKeywords: z.string().trim().max(300).nullable().optional(),
    ogImage: z
      .url({ protocol: /^https?$/, error: "OG image must be an http/https URL" })
      .nullable()
      .optional(),
    categoryId: z.uuid("Invalid category ID"),
    brandId: z.uuid("Invalid brand ID").nullable().optional(),
    variants: z
      .array(variantInputSchema)
      .min(1, "At least one product variant is required")
      .max(50, "Cannot create more than 50 variants at once"),
    images: z
      .array(productImageInputSchema)
      .max(20, "Cannot attach more than 20 images at once")
      .optional(),
  }),
});

export type CreateProductInput = z.infer<typeof createProductSchema>["body"];

export const updateProductSchema = z.object({
  params: z.object({
    id: z.uuid("Invalid product ID"),
  }),
  body: z
    .object({
      name: z.string().trim().min(2).max(180).optional(),
      slug: slugSchema.optional(),
      shortDescription: z.string().trim().max(500).nullable().optional(),
      description: z.string().trim().max(15000).nullable().optional(),
      status: z.enum(ProductStatus).optional(),
      fulfillmentType: z.enum(FulfillmentType).optional(),
      isFeatured: z.boolean().optional(),
      metaTitle: z.string().trim().max(160).nullable().optional(),
      metaDescription: z.string().trim().max(320).nullable().optional(),
      metaKeywords: z.string().trim().max(300).nullable().optional(),
      ogImage: z
      .url({ protocol: /^https?$/, error: "OG image must be an http/https URL" })
      .nullable()
      .optional(),
      categoryId: z.uuid("Invalid category ID").optional(),
      brandId: z.uuid("Invalid brand ID").nullable().optional(),
    })
    .refine((data) => Object.keys(data).length > 0, {
      message: "At least one field is required to update",
    }),
});

export type UpdateProductInput = z.infer<typeof updateProductSchema>["body"];

export const listProductsSchema = z.object({
  query: z
    .object({
      page: z.coerce.number().int().positive().optional(),
      limit: z.coerce.number().int().positive().max(100).optional(),
      search: z.string().trim().max(120).optional(),
      category: z.string().trim().min(1).max(160).optional(),
      brand: z.string().trim().min(1).max(160).optional(),
      status: z.enum(ProductStatus).optional(),
      fulfillmentType: z.enum(FulfillmentType).optional(),
      isFeatured: z
        .enum(["true", "false"])
        .transform((v) => v === "true")
        .optional(),
      inStock: z
        .enum(["true", "false"])
        .transform((v) => v === "true")
        .optional(),
      minPrice: moneySchema.optional(),
      maxPrice: moneySchema.optional(),
      sortBy: z
        .enum([
          "best_selling",
          "trending",
          "relevance",
          "newest",
          "oldest",
          "name_asc",
          "name_desc",
          "price_asc",
          "price_desc",
        ])
        .default("best_selling"),
    })
    .superRefine((data, ctx) => {
      if (
        data.minPrice !== undefined &&
        data.maxPrice !== undefined &&
        new Prisma.Decimal(data.minPrice).gt(data.maxPrice)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["minPrice"],
          message: "minPrice cannot be greater than maxPrice",
        });
      }
    }),
});

export type ListProductsQuery = z.infer<typeof listProductsSchema>["query"];

export const productIdParamSchema = z.object({
  params: z.object({
    id: z.uuid("Invalid product ID"),
  }),
});

export const productIdentifierParamSchema = z.object({
  params: z.object({
    identifier: z.string().trim().min(1, "Product identifier is required"),
  }),
});

export const createVariantSchema = z.object({
  params: z.object({
    id: z.uuid("Invalid product ID"),
  }),
  body: variantInputSchema,
});

export const updateVariantSchema = z.object({
  params: z.object({
    id: z.uuid("Invalid product ID"),
    variantId: z.uuid("Invalid variant ID"),
  }),
  body: z
    .object({
      name: z.string().trim().min(1).max(120).optional(),
      sku: z
        .string()
        .trim()
        .min(2)
        .max(64)
        .transform((v) => v.toUpperCase())
        .optional(),
      barcode: z.string().trim().min(2).max(64).nullable().optional(),
      price: moneySchema.optional(),
      compareAtPrice: moneySchema.nullable().optional(),
      costPrice: moneySchema.nullable().optional(),
      attributes: variantAttributesSchema.nullable(),
      image: z
        .url({ protocol: /^https?$/, error: "Variant image must be an HTTP(S) URL" })
        .max(500)
        .nullable()
        .optional(),
      isDefault: z.boolean().optional(),
      isActive: z.boolean().optional(),
    })
    .refine((data) => Object.keys(data).length > 0, {
      message: "At least one field is required to update",
    }),
});

export type UpdateVariantInput = z.infer<typeof updateVariantSchema>["body"];

export const variantParamSchema = z.object({
  params: z.object({
    id: z.uuid("Invalid product ID"),
    variantId: z.uuid("Invalid variant ID"),
  }),
});

export const addProductImageSchema = z.object({
  params: z.object({
    id: z.uuid("Invalid product ID"),
  }),
  body: productImageInputSchema,
});

export const updateProductImageSchema = z.object({
  params: z.object({
    id: z.uuid("Invalid product ID"),
    imageId: z.uuid("Invalid image ID"),
  }),
  body: z
    .object({
      altText: z.string().trim().max(200).nullable().optional(),
      sortOrder: z.coerce.number().int().min(0).max(1000).optional(),
      isPrimary: z.boolean().optional(),
    })
    .refine((data) => Object.keys(data).length > 0, {
      message: "At least one field is required to update",
    }),
});

export type UpdateProductImageInput = z.infer<
  typeof updateProductImageSchema
>["body"];

export const productImageParamSchema = z.object({
  params: z.object({
    id: z.uuid("Invalid product ID"),
    imageId: z.uuid("Invalid image ID"),
  }),
});

export const bulkUpdateProductStatusSchema = z.object({
  body: z.object({
    productIds: z
      .array(z.uuid("Invalid product ID"))
      .min(1, "Select at least one product")
      .max(50, "Cannot update more than 50 products at once"),
    status: z.enum(ProductStatus),
  }),
});

export type BulkUpdateProductStatusInput = z.infer<
  typeof bulkUpdateProductStatusSchema
>["body"];
