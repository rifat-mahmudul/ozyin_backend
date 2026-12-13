const BD_MOBILE_REGEX = /^01[3-9]\d{8}$/;

/**
 * Normalizes Bangladeshi mobile numbers (+8801..., 8801..., 01...) to 11-digit local format (01XXXXXXXXX).
 * Returns null if the input is not a valid Bangladeshi mobile number.
 */
export const normalizeBangladeshPhone = (raw: string): string | null => {
  const cleaned = raw.replace(/[\s\-()]+/g, "");

  let normalized = cleaned;
  if (normalized.startsWith("+880")) {
    normalized = normalized.slice(3);
  } else if (normalized.startsWith("880")) {
    normalized = normalized.slice(2);
  }

  return BD_MOBILE_REGEX.test(normalized) ? normalized : null;
};
