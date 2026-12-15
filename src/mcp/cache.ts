export const TTL_MS = {
  LIVE: 60 * 60 * 1000, // 1 hour (AQI, wind, Overpass)
  CLIMATE: 24 * 60 * 60 * 1000, // 24 hours (NASA POWER)
  SOILGRIDS: 24 * 60 * 60 * 1000, // 24 hours (ISRIC SoilGrids LRU)
  WMS_CAPABILITIES: 24 * 60 * 60 * 1000, // 24 hours (Bhuvan WMS GetCapabilities)
  GEOCODE: 7 * 24 * 60 * 60 * 1000, // 7 days (Nominatim / PIN)
  TERRAIN_SOIL: 30 * 24 * 60 * 60 * 1000, // 30 days (DEM)
} as const;

interface CacheEntry<T> {
  value: T;
  storedAt: number;
  expiresAt: number;
}

export interface CacheFetchResult<T> {
  value: T;
  fromCache: boolean;
  stale: boolean;
  storedAt: string;
}

export function createAbortError(message = 'Operation aborted'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

export function isAbortOrTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === 'AbortError' || err.name === 'TimeoutError') return true;
  return /\b(abort|aborted|timeout|timed out|deadline)\b/i.test(err.message);
}

/**
 * In-memory LRU cache with TTL expiry and stale-on-error fallback.
 * Reads promote keys to most-recently-used so evictions always drop least-recently-used entries.
 */
export class StaleTtlCache {
  private readonly store = new Map<string, CacheEntry<unknown>>();
  private readonly maxEntries: number;

  constructor(maxEntries = 600) {
    this.maxEntries = maxEntries;
  }

  get<T>(key: string): CacheEntry<T> | undefined {
    const entry = this.store.get(key) as CacheEntry<T> | undefined;
    if (entry !== undefined) {
      // Promote to MRU position in Map insertion order
      this.store.delete(key);
      this.store.set(key, entry);
    }
    return entry;
  }

  set<T>(key: string, value: T, ttlMs: number): CacheEntry<T> {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    const now = Date.now();
    const entry: CacheEntry<T> = {
      value,
      storedAt: now,
      expiresAt: now + ttlMs,
    };
    this.store.set(key, entry);
    return entry;
  }

  async getOrFetch<T>(
    key: string,
    ttlMs: number,
    fetcher: () => Promise<T>
  ): Promise<CacheFetchResult<T>> {
    const existing = this.get<T>(key);
    const now = Date.now();
    if (existing && existing.expiresAt > now) {
      return {
        value: existing.value,
        fromCache: true,
        stale: false,
        storedAt: new Date(existing.storedAt).toISOString(),
      };
    }

    try {
      const fresh = await fetcher();
      const entry = this.set(key, fresh, ttlMs);
      return {
        value: fresh,
        fromCache: false,
        stale: false,
        storedAt: new Date(entry.storedAt).toISOString(),
      };
    } catch (err) {
      if (existing && !isAbortOrTimeoutError(err)) {
        return {
          value: existing.value,
          fromCache: true,
          stale: true,
          storedAt: new Date(existing.storedAt).toISOString(),
        };
      }
      if (existing) {
        return {
          value: existing.value,
          fromCache: true,
          stale: true,
          storedAt: new Date(existing.storedAt).toISOString(),
        };
      }
      throw err;
    }
  }

  clear(): void {
    this.store.clear();
  }

  size(): number {
    return this.store.size;
  }
}

export class AsyncSemaphore {
  private active = 0;
  private readonly queue: Array<() => void> = [];
  private readonly limit: number;

  constructor(limit = 1) {
    this.limit = Math.max(1, limit);
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active += 1;
    try {
      return await task();
    } finally {
      this.active -= 1;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    if (signal?.aborted) return Promise.reject(createAbortError('Rate-limited request aborted'));
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError('Rate-limited request aborted'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError('Rate-limited request aborted'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Serialized queued rate limiter that enforces at least `minIntervalMs` between
 * consecutive upstream request starts, honoring AbortSignal so callers never hang past deadlines.
 */
export class QueuedRateLimiter {
  private tail: Promise<void> = Promise.resolve();
  private lastStartMs = 0;
  private readonly minIntervalMs: number;

  constructor(minIntervalMs: number) {
    this.minIntervalMs = Math.max(0, minIntervalMs);
  }

  run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) {
      return Promise.reject(createAbortError('Rate-limited request aborted'));
    }

    const resultPromise = this.tail.then(async () => {
      if (signal?.aborted) {
        throw createAbortError('Rate-limited request aborted');
      }
      const now = Date.now();
      const waitMs = this.lastStartMs > 0 ? Math.max(0, this.minIntervalMs - (now - this.lastStartMs)) : 0;
      if (waitMs > 0) {
        await sleepWithAbort(waitMs, signal);
      }
      if (signal?.aborted) {
        throw createAbortError('Rate-limited request aborted');
      }
      this.lastStartMs = Date.now();
      return task();
    });

    // Advance queue tail regardless of task success or failure
    this.tail = resultPromise.then(
      () => undefined,
      () => undefined
    );

    return resultPromise;
  }

  reset(): void {
    this.lastStartMs = 0;
  }
}

export const geoCache = new StaleTtlCache(600);
export const soilGridsCache = new StaleTtlCache(300);
export const overpassSemaphore = new AsyncSemaphore(3);
export const nominatimRateLimiter = new QueuedRateLimiter(1_000);
export const soilGridsRateLimiter = new QueuedRateLimiter(12_000);
export const nominatimSemaphore = new AsyncSemaphore(1);
