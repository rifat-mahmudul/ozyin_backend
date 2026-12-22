import { promises as dns } from "node:dns";
import disposableDomains from "disposable-email-domains";
import mailchecker from "mailchecker";

import { env } from "../config/env.config.js";
import { HTTP_STATUS } from "../constants/http-status.constants.js";
import { ApiError } from "./ApiError.js";

const ALLOWED_MAJOR_PROVIDERS = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "yahoo.co.uk",
  "yahoo.in",
  "ymail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "proton.me",
  "protonmail.com",
  "zoho.com",
  "aol.com",
  "gmx.com",
  "fastmail.com",
]);

const EXTRA_DISPOSABLE_DOMAINS = new Set([
  "10mail.org",
  "10minutemail.co.za",
  "10minutemail.com",
  "10minutemail.net",
  "10minutemail.org",
  "burnermail.io",
  "crazymailing.com",
  "dispostable.com",
  "emailfake.com",
  "emailondeck.com",
  "example.com",
  "example.net",
  "example.org",
  "fakeinbox.com",
  "fontgene.org",
  "generator.email",
  "getnada.com",
  "guerrillamail.com",
  "guerrillamail.net",
  "guerrillamail.org",
  "inboxbear.com",
  "maildrop.cc",
  "mailinator.com",
  "mailinator.net",
  "mailnesia.com",
  "mailsac.com",
  "mintemail.com",
  "moakt.com",
  "mohmal.com",
  "mytemp.email",
  "obcma.com",
  "sharklasers.com",
  "temp-mail.io",
  "temp-mail.org",
  "tempail.com",
  "tempmail.org",
  "tempmail.plus",
  "tempmailo.com",
  "test.com",
  "throwawaymail.com",
  "trashmail.com",
  "yopmail.com",
  "yopmail.fr",
  "yopmail.net",
]);

const KNOWN_DISPOSABLE_MX_SUFFIXES = [
  "10minutemail.com",
  "1secmail.com",
  "burnermail.io",
  "crazymailing.com",
  "dispostable.com",
  "dropmail.me",
  "emailfake.com",
  "emailondeck.com",
  "fakemail.net",
  "fexpost.com",
  "generator.email",
  "getnada.com",
  "guerrillamail.com",
  "inboxkitten.com",
  "mail.tm",
  "mailcatch.com",
  "maildrop.cc",
  "mailinator.com",
  "mailnesia.com",
  "mailsac.com",
  "mailto.plus",
  "mintemail.com",
  "moakt.com",
  "mohmal.com",
  "rover.info",
  "sharklasers.com",
  "spamgourmet.com",
  "temp-mail.org",
  "tempmail.plus",
  "tempmailo.com",
  "throwawaymail.com",
  "tmailor.com",
  "trashmail.com",
  "yopmail.com",
];

const BLOCKLIST = new Set<string>();
for (const raw of disposableDomains) {
  const normalized = raw.trim().toLowerCase().replace(/\.+$/, "");
  if (normalized && !ALLOWED_MAJOR_PROVIDERS.has(normalized)) {
    BLOCKLIST.add(normalized);
  }
}
for (const extra of EXTRA_DISPOSABLE_DOMAINS) {
  if (!ALLOWED_MAJOR_PROVIDERS.has(extra)) {
    BLOCKLIST.add(extra);
  }
}

const DOMAIN_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const DOMAIN_CACHE_MAX_SIZE = 5000;
const LIVE_CHECK_TIMEOUT_MS = 2500;

const liveDomainCache = new Map<
  string,
  { disposable: boolean; expiresAt: number }
>();

const readCache = (domain: string): boolean | null => {
  const hit = liveDomainCache.get(domain);
  if (!hit) return null;
  if (hit.expiresAt <= Date.now()) {
    liveDomainCache.delete(domain);
    return null;
  }
  return hit.disposable;
};

const writeCache = (domain: string, disposable: boolean): void => {
  if (liveDomainCache.size >= DOMAIN_CACHE_MAX_SIZE) {
    const oldestKey = liveDomainCache.keys().next().value;
    if (oldestKey) liveDomainCache.delete(oldestKey);
  }
  liveDomainCache.set(domain, {
    disposable,
    expiresAt: Date.now() + DOMAIN_CACHE_TTL_MS,
  });
};

export const DISPOSABLE_EMAIL_ERROR_MESSAGE =
  "Temporary or disposable email addresses are not allowed. Please use a permanent email address.";

export function extractEmailDomain(email: string): string | null {
  const normalized = email.trim().toLowerCase();
  const atIndex = normalized.lastIndexOf("@");
  if (atIndex <= 0 || atIndex === normalized.length - 1) return null;
  const domain = normalized.slice(atIndex + 1).replace(/\.+$/, "");
  if (!domain || !domain.includes(".")) return null;
  return domain;
}

const RESERVED_TLDS = [".example", ".invalid", ".localhost", ".local", ".test"];

export function isDisposableDomain(domain: string): boolean {
  const normalized = domain.trim().toLowerCase().replace(/\.+$/, "");
  if (!normalized) return false;
  if (ALLOWED_MAJOR_PROVIDERS.has(normalized)) return false;

  if (env.NODE_ENV === "test" && normalized.endsWith(".ozyin.local")) {
    return false;
  }

  if (RESERVED_TLDS.some((tld) => normalized.endsWith(tld))) {
    return true;
  }

  const parts = normalized.split(".");
  for (let i = 0; i <= parts.length - 2; i += 1) {
    const candidate = parts.slice(i).join(".");
    if (ALLOWED_MAJOR_PROVIDERS.has(candidate)) return false;
    if (BLOCKLIST.has(candidate)) return true;
  }

  return false;
}

export function isDisposableEmail(email: string): boolean {
  const normalized = email.trim().toLowerCase();
  const domain = extractEmailDomain(normalized);
  if (!domain) return false;
  if (ALLOWED_MAJOR_PROVIDERS.has(domain)) return false;

  if (isDisposableDomain(domain)) {
    return true;
  }

  const sanitizedEmail = `${normalized.slice(0, normalized.lastIndexOf("@"))}@${domain}`;
  if (!mailchecker.isValid(sanitizedEmail)) {
    return true;
  }

  return false;
}

const isKnownDisposableMxHost = (mxHost: string): boolean => {
  const normalized = mxHost.trim().toLowerCase().replace(/\.+$/, "");
  if (!normalized) return false;
  if (isDisposableDomain(normalized)) return true;
  return KNOWN_DISPOSABLE_MX_SUFFIXES.some(
    (suffix) => normalized === suffix || normalized.endsWith(`.${suffix}`),
  );
};

const fetchWithTimeout = async (url: string): Promise<Response> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LIVE_CHECK_TIMEOUT_MS);
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
  } finally {
    clearTimeout(timer);
  }
};

const checkDeBounceApi = async (domain: string): Promise<boolean | null> => {
  try {
    const res = await fetchWithTimeout(
      `https://disposable.debounce.io/?email=${encodeURIComponent(`check@${domain}`)}`,
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { disposable?: boolean | string };
    if (data.disposable === true || data.disposable === "true") return true;
    if (data.disposable === false || data.disposable === "false") return false;
    return null;
  } catch {
    return null;
  }
};

const checkKickboxApi = async (domain: string): Promise<boolean | null> => {
  try {
    const res = await fetchWithTimeout(
      `https://open.kickbox.com/v1/disposable/${encodeURIComponent(domain)}`,
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { disposable?: boolean };
    if (data.disposable === true) return true;
    if (data.disposable === false) return false;
    return null;
  } catch {
    return null;
  }
};

const checkDnsMx = async (
  domain: string,
): Promise<{ hasMx: boolean; isDisposableMx: boolean; definitive: boolean }> => {
  try {
    const records = await dns.resolveMx(domain);
    if (!records || records.length === 0) {
      return { hasMx: false, isDisposableMx: false, definitive: true };
    }
    const isDisposableMx = records.some((r) =>
      isKnownDisposableMxHost(r.exchange),
    );
    return { hasMx: true, isDisposableMx, definitive: true };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOTFOUND" || code === "ENODATA") {
      return { hasMx: false, isDisposableMx: false, definitive: true };
    }
    return { hasMx: true, isDisposableMx: false, definitive: false };
  }
};

export async function isDisposableEmailLive(
  email: string,
  options?: { forceLiveChecks?: boolean },
): Promise<{ disposable: boolean; reason?: "BLOCKLIST" | "LIVE_API" | "MX" }> {
  const domain = extractEmailDomain(email);
  if (!domain) return { disposable: false };
  if (ALLOWED_MAJOR_PROVIDERS.has(domain)) return { disposable: false };

  // Layer 1: Static blocklists (disposable-email-domains + mailchecker + extras)
  if (isDisposableEmail(email)) {
    return { disposable: true, reason: "BLOCKLIST" };
  }

  // Skip external network calls during automated tests unless explicitly requested
  if (env.NODE_ENV === "test" && !options?.forceLiveChecks) {
    return { disposable: false };
  }

  // Layer 2: In-memory TTL cache
  const cached = readCache(domain);
  if (cached !== null) {
    return cached
      ? { disposable: true, reason: "LIVE_API" }
      : { disposable: false };
  }

  // Layer 3 & 4: Parallel live DeBounce + Kickbox Open + DNS MX checks
  const [debounceResult, kickboxResult, mxResult] = await Promise.allSettled([
    checkDeBounceApi(domain),
    checkKickboxApi(domain),
    checkDnsMx(domain),
  ]);

  const debounceDisposable =
    debounceResult.status === "fulfilled" ? debounceResult.value : null;
  const kickboxDisposable =
    kickboxResult.status === "fulfilled" ? kickboxResult.value : null;

  if (debounceDisposable === true || kickboxDisposable === true) {
    BLOCKLIST.add(domain);
    writeCache(domain, true);
    return { disposable: true, reason: "LIVE_API" };
  }

  if (mxResult.status === "fulfilled" && mxResult.value.definitive) {
    if (mxResult.value.isDisposableMx) {
      BLOCKLIST.add(domain);
      writeCache(domain, true);
      return { disposable: true, reason: "MX" };
    }
    if (!mxResult.value.hasMx) {
      writeCache(domain, true);
      return { disposable: true, reason: "MX" };
    }
  }

  // Cache negative result only when at least one live API responded cleanly
  if (debounceDisposable === false || kickboxDisposable === false) {
    writeCache(domain, false);
  }

  return { disposable: false };
}

export async function assertNotDisposableEmail(email: string): Promise<void> {
  const result = await isDisposableEmailLive(email);
  if (result.disposable) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      result.reason === "MX"
        ? "This email domain cannot receive permanent emails. Please use a valid permanent email address."
        : DISPOSABLE_EMAIL_ERROR_MESSAGE,
    );
  }
}

export function getDisposableDomainCount(): number {
  return BLOCKLIST.size;
}
