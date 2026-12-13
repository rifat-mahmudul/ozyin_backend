import { randomBytes } from "node:crypto";

/**
 * Converts a display name into a URL-safe lowercase slug.
 */
export const slugify = (input: string): string => {
  return input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
};

/**
 * Resolves a unique slug from a base string when slug auto-generation is requested.
 */
export const resolveUniqueSlug = async (
  baseInput: string,
  existsFn: (candidate: string) => Promise<boolean>,
): Promise<string> => {
  const base = slugify(baseInput);
  if (base.length < 2) {
    return "";
  }

  if (!(await existsFn(base))) {
    return base;
  }

  for (let suffix = 2; suffix <= 25; suffix += 1) {
    const candidate = `${base}-${suffix}`;
    if (!(await existsFn(candidate))) {
      return candidate;
    }
  }

  return `${base}-${randomBytes(3).toString("hex")}`;
};

export const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
