import { RequestHandler } from "express";
import { env } from "../config/env.config.js";
import { HTTP_STATUS } from "../constants/http-status.constants.js";
import { logger } from "../lib/logger.js";
import { prisma } from "../lib/prisma.js";
import { publishRealtimeNotification } from "../modules/notifications/realtime-notification.service.js";

const TOR_BULK_EXIT_URL = "https://check.torproject.org/torbulkexitlist";
const TOR_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;
const SETTING_CACHE_TTL_MS = 15 * 1000;

const normalizeIp = (rawIp?: string | null): string => {
  if (!rawIp) return "";
  const first = rawIp.split(",")[0]?.trim() ?? "";
  return first.startsWith("::ffff:") ? first.slice(7) : first;
};

let syncedTorIps = new Set<string>(env.TOR_BLOCKED_IPS_LIST.map(normalizeIp));
let testTorIps = new Set<string>();
let lastSyncedAt: Date | null = null;
let syncTimer: ReturnType<typeof setInterval> | null = null;
const recentTorAlertIps = new Map<string, number>();
const TOR_ALERT_COOLDOWN_MS = 60_000;

let cachedBlockTor: { value: boolean; expiresAt: number } | null = null;

export const invalidateTorSettingCache = (): void => {
  cachedBlockTor = null;
};

const isTorBlockingEnabled = async (): Promise<boolean> => {
  const now = Date.now();
  if (cachedBlockTor && cachedBlockTor.expiresAt > now) {
    return cachedBlockTor.value;
  }

  const setting = await prisma.storeSetting.findUnique({
    where: { key: "default" },
    select: { blockTorTraffic: true },
  });

  const enabled = setting?.blockTorTraffic ?? true;
  cachedBlockTor = {
    value: enabled,
    expiresAt: now + SETTING_CACHE_TTL_MS,
  };
  return enabled;
};

export const syncTorExitList = async (): Promise<number> => {
  if (!env.TOR_EXIT_LIST_SYNC_ENABLED) {
    return syncedTorIps.size;
  }

  try {
    const res = await fetch(TOR_BULK_EXIT_URL, {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const text = await res.text();
    const parsed = new Set<string>(
      env.TOR_BLOCKED_IPS_LIST.map(normalizeIp).filter(Boolean),
    );
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      parsed.add(normalizeIp(trimmed));
    }
    if (parsed.size > 0) {
      syncedTorIps = parsed;
      lastSyncedAt = new Date();
      logger.info(
        { count: syncedTorIps.size },
        "Synchronized Tor bulk exit node IP blocklist",
      );
    }
  } catch (err) {
    logger.warn(
      { err },
      "Failed to refresh Tor exit list; retaining previously cached exit IPs",
    );
  }

  return syncedTorIps.size;
};

export const startTorExitListScheduler = (): void => {
  if (!env.TOR_EXIT_LIST_SYNC_ENABLED || syncTimer) return;
  void syncTorExitList();
  syncTimer = setInterval(() => {
    void syncTorExitList();
  }, TOR_SYNC_INTERVAL_MS);
  syncTimer.unref();
};

export const getTorStatus = () => ({
  loadedExitNodes: syncedTorIps.size + testTorIps.size,
  syncEnabled: env.TOR_EXIT_LIST_SYNC_ENABLED,
  lastSyncedAt,
});

export const setTestTorExitIps = (ips: string[]): void => {
  testTorIps = new Set(ips.map(normalizeIp).filter(Boolean));
};

export const torBlockerMiddleware: RequestHandler = async (req, res, next) => {
  try {
    const enabled = await isTorBlockingEnabled();
    if (!enabled) {
      next();
      return;
    }

    const cfCountry = req.get("cf-ipcountry")?.trim().toUpperCase();
    const clientIp = normalizeIp(req.ip);
    const isTorHeader = cfCountry === "T1";
    const isTorExitIp =
      Boolean(clientIp) &&
      (syncedTorIps.has(clientIp) || testTorIps.has(clientIp));

    if (isTorHeader || isTorExitIp) {
      logger.warn(
        {
          ip: clientIp,
          path: req.originalUrl,
          reason: isTorHeader ? "CF-IPCountry:T1" : "TOR_EXIT_NODE",
        },
        "Blocked Tor network access attempt",
      );

      const nowMs = Date.now();
      const alertKey = clientIp || "unknown";
      const lastAlert = recentTorAlertIps.get(alertKey) ?? 0;
      if (nowMs - lastAlert > TOR_ALERT_COOLDOWN_MS) {
        recentTorAlertIps.set(alertKey, nowMs);
        if (recentTorAlertIps.size > 500) {
          const oldest = recentTorAlertIps.keys().next().value;
          if (oldest) recentTorAlertIps.delete(oldest);
        }
        publishRealtimeNotification({
          type: "RISK_ALERT",
          severity: "danger",
          title: "Tor Access Attempt Blocked",
          message: `Rejected anonymous Tor request on ${req.originalUrl} (${isTorHeader ? "CF-IPCountry: T1" : "Tor Exit IP"}).`,
          href: "/admin/risk",
        });
      }

      res.status(HTTP_STATUS.FORBIDDEN).json({
        success: false,
        code: "TOR_BLOCKED",
        message:
          "Access through Tor Browser or anonymous Tor exit nodes is blocked for order security. Please use a standard connection.",
      });
      return;
    }

    next();
  } catch {
    // Fail open if setting query unexpectedly glitches rather than locking out legitimate traffic
    next();
  }
};
