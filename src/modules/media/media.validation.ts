import { z } from "zod";

export const ALLOWED_MEDIA_FOLDERS = [
  "products",
  "categories",
  "brands",
  "offers",
  "banners",
  "seo",
  "variants",
  "avatars",
] as const;

export type MediaFolder = (typeof ALLOWED_MEDIA_FOLDERS)[number];

export const uploadImageSchema = z.object({
  query: z.object({
    folder: z.enum(ALLOWED_MEDIA_FOLDERS).default("products"),
    kind: z.enum(["auto", "image", "video"]).default("auto"),
  }),
});

export type UploadImageQuery = z.infer<typeof uploadImageSchema>["query"];

export const deleteImageSchema = z.object({
  body: z.object({
    publicId: z
      .string()
      .trim()
      .min(1, "publicId is required")
      .max(255, "publicId cannot exceed 255 characters"),
    resourceType: z.enum(["image", "video"]).default("image"),
  }),
});

export type DeleteImageInput = z.infer<typeof deleteImageSchema>["body"];
