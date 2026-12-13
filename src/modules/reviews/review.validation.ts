import { z } from "zod";
import { ReviewStatus } from "../../generated/prisma/client.js";

export const productIdParamSchema = z.object({
  params: z.object({
    productId: z.string().uuid("Invalid product ID"),
  }),
  query: z.object({
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(50).optional(),
  }),
});

export type PublicProductReviewsQuery = z.infer<
  typeof productIdParamSchema
>["query"];

export const createReviewSchema = z.object({
  body: z.object({
    productId: z.string().uuid("Invalid product ID"),
    rating: z.coerce.number().int().min(1).max(5),
    title: z.string().trim().min(2).max(120).optional(),
    comment: z
      .string()
      .trim()
      .min(4, "Please write a brief review (at least 4 characters)")
      .max(1500),
  }),
});

export type CreateReviewInput = z.infer<typeof createReviewSchema>["body"];

export const listAdminReviewsSchema = z.object({
  query: z.object({
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    status: z.enum(ReviewStatus).optional(),
    rating: z.coerce.number().int().min(1).max(5).optional(),
    search: z.string().trim().max(120).optional(),
  }),
});

export type ListAdminReviewsQuery = z.infer<
  typeof listAdminReviewsSchema
>["query"];

export const moderateReviewSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid review ID"),
  }),
  body: z
    .object({
      status: z.enum(ReviewStatus).optional(),
      adminReply: z.string().trim().max(1000).nullable().optional(),
    })
    .refine((d) => Object.keys(d).length > 0, {
      message: "Provide status or adminReply to update",
    }),
});

export type ModerateReviewInput = z.infer<
  typeof moderateReviewSchema
>["body"];

export const reviewIdParamSchema = z.object({
  params: z.object({
    id: z.string().uuid("Invalid review ID"),
  }),
});
