const BD_MOBILE_REGEX = /^01[3-9]\d{8}$/;
const REPEATED_SUBSCRIBER_REGEX = /(\d)\1{6,}/;
const ZERO_PADDED_SUBSCRIBER_REGEX = /^0{6,}\d{1,2}$/;

const BLOCKED_DUMMY_PHONES = new Set([
  "01700000000",
  "01700000001",
  "01711111111",
  "01800000000",
  "01811111111",
  "01900000000",
  "01911111111",
  "01600000000",
  "01500000000",
  "01400000000",
  "01300000000",
]);

/**
 * Normalizes Bangladeshi mobile numbers (+8801..., 8801..., 01...) to 11-digit local format (01XXXXXXXXX).
 * Rejects invalid formats and obvious fake/repeated dummy numbers.
 */
export const normalizeBangladeshPhone = (raw: string): string | null => {
  const cleaned = raw.replace(/[\s\-()]+/g, "");

  let normalized = cleaned;
  if (normalized.startsWith("00880")) {
    normalized = normalized.slice(4);
  } else if (normalized.startsWith("+880")) {
    normalized = normalized.slice(3);
  } else if (normalized.startsWith("880")) {
    normalized = normalized.slice(2);
  }

  if (!BD_MOBILE_REGEX.test(normalized)) {
    return null;
  }

  if (BLOCKED_DUMMY_PHONES.has(normalized)) {
    return null;
  }

  const subscriber = normalized.slice(3);
  if (
    REPEATED_SUBSCRIBER_REGEX.test(subscriber) ||
    ZERO_PADDED_SUBSCRIBER_REGEX.test(subscriber)
  ) {
    return null;
  }

  return normalized;
};
