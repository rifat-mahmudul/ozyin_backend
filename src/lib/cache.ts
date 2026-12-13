import Redis from "ioredis";

import { env } from "../config/env.config.js";
import { logger } from "./logger.js";

interface MemoryCacheEntry {
  value: string;
  expiresAt: number;
}

const MAX_MEMORY_ENTRIES = 600;
const memoryCache = new Map<string, MemoryCacheEntry>();

let redisClient: Redis | null = null;
let redisReady = false;

if (env.REDIS_URL && env.NODE_ENV !== "test") {
  try {
    redisClient = new Redis(env.REDIS_URL, {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectTimeout: 1500,
      retryStrategy(times) {
        if (times > 5) return null;
        return Math.min(times * 500, 3000);
      },
    });

    redisClient.on("ready", () => {
      redisReady = true;
      logger.info("Redis cache connected and ready");
    });

    redisClient.on("error", () => {
      redisReady = false;
    });

    redisClient.on("close", () => {
      redisReady = false;
    });

    void redisClient.connect().catch(() => {
      redisReady = false;
    });
  } catch {
    redisClient = null;
    redisReady = false;
  }
}

function getFromMemory(key: string): string | null {
  const entry = memoryCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    memoryCache.delete(key);
    return null;
  }
  return entry.value;
}

function setInMemory(key: string, value: string, ttlSeconds: number): void {
  if (memoryCache.size >= MAX_MEMORY_ENTRIES) {
    const oldestKey = memoryCache.keys().next().value;
    if (oldestKey) {
      memoryCache.delete(oldestKey);
    }
  }
  memoryCache.set(key, {
    value,
    expiresAt: Date.now() + ttlSeconds * 1000,
  });
}

export async function cacheGetOrSet<T>(
  key: string,
  ttlSeconds: number,
  loader: () => Promise<T>,
): Promise<T> {
  const effectiveTtl = Math.max(1, ttlSeconds);

  if (redisClient && redisReady) {
    try {
      const hit = await redisClient.get(key);
      if (hit !== null) {
        return JSON.parse(hit) as T;
      }
      const fresh = await loader();
      const serialized = JSON.stringify(fresh);
      void redisClient.set(key, serialized, "EX", effectiveTtl).catch(() => undefined);
      return fresh;
    } catch {
      // Fallback transparently to memory/loader on transient Redis error
    }
  }

  const memHit = getFromMemory(key);
  if (memHit !== null) {
    return JSON.parse(memHit) as T;
  }

  const fresh = await loader();
  const serialized = JSON.stringify(fresh);
  setInMemory(key, serialized, effectiveTtl);

  return fresh;
}

export async function cacheInvalidatePrefix(prefix: string): Promise<void> {
  for (const key of memoryCache.keys()) {
    if (key.startsWith(prefix)) {
      memoryCache.delete(key);
    }
  }

  if (redisClient && redisReady) {
    try {
      let cursor = "0";
      do {
        const [nextCursor, keys] = await redisClient.scan(
          cursor,
          "MATCH",
          `${prefix}*`,
          "COUNT",
          100,
        );
        cursor = nextCursor;
        if (keys.length > 0) {
          await redisClient.del(...keys);
        }
      } while (cursor !== "0");
    } catch {
      // Ignore transient Redis errors on invalidation
    }
  }
}

export async function cacheInvalidatePrefixes(prefixes: string[]): Promise<void> {
  await Promise.all(prefixes.map((p) => cacheInvalidatePrefix(p)));
}

export function getCacheStatus() {
  return {
    backend: redisClient && redisReady ? ("redis" as const) : ("memory" as const),
    redisConfigured: Boolean(env.REDIS_URL),
    redisConnected: redisReady,
    memoryKeys: memoryCache.size,
  };
}

const MAX_COUNTER_ENTRIES = 2000;
const rateCounterMemory = new Map<string, { count: number; expiresAt: number }>();

const pruneExpiredCounters = (now: number) => {
  if (rateCounterMemory.size < MAX_COUNTER_ENTRIES) return;
  for (const [k, v] of rateCounterMemory.entries()) {
    if (now > v.expiresAt) {
      rateCounterMemory.delete(k);
    }
  }
  while (rateCounterMemory.size >= MAX_COUNTER_ENTRIES) {
    const oldest = rateCounterMemory.keys().next().value;
    if (!oldest) break;
    rateCounterMemory.delete(oldest);
  }
};

export async function incrementCounterWindow(
  key: string,
  windowSeconds: number,
): Promise<number> {
  if (redisClient && redisReady) {
    try {
      const results = await redisClient
        .multi()
        .incr(key)
        .expire(key, windowSeconds, "NX")
        .exec();
      const count = Number(results?.[0]?.[1] ?? 1);
      if (Number.isFinite(count) && count > 0) {
        return count;
      }
    } catch {
      // Fallback to in-memory counter
    }
  }

  const now = Date.now();
  const existing = rateCounterMemory.get(key);
  if (!existing || now > existing.expiresAt) {
    pruneExpiredCounters(now);
    rateCounterMemory.set(key, {
      count: 1,
      expiresAt: now + windowSeconds * 1000,
    });
    return 1;
  }

  existing.count += 1;
  return existing.count;
}

export async function getCounterWindow(key: string): Promise<number> {
  if (redisClient && redisReady) {
    try {
      const raw = await redisClient.get(key);
      return raw ? Number(raw) || 0 : 0;
    } catch {
      // Fallback to in-memory counter
    }
  }

  const existing = rateCounterMemory.get(key);
  if (!existing || Date.now() > existing.expiresAt) {
    rateCounterMemory.delete(key);
    return 0;
  }
  return existing.count;
}

export async function clearCounterWindow(key: string): Promise<void> {
  rateCounterMemory.delete(key);
  if (redisClient && redisReady) {
    try {
      await redisClient.del(key);
    } catch {
      // Ignore transient Redis error
    }
  }
}

export async function disconnectCache(): Promise<void> {
  memoryCache.clear();
  rateCounterMemory.clear();
  if (redisClient) {
    try {
      await redisClient.quit();
    } catch {
      redisClient.disconnect();
    } finally {
      redisClient = null;
      redisReady = false;
    }
  }
}
