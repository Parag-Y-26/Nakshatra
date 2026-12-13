export const TTL_MS = {
  LIVE: 60 * 60 * 1000, // 1 hour (AQI, wind, Overpass)
  CLIMATE: 24 * 60 * 60 * 1000, // 24 hours (NASA POWER)
  GEOCODE: 7 * 24 * 60 * 60 * 1000, // 7 days (Nominatim / PIN)
  TERRAIN_SOIL: 30 * 24 * 60 * 60 * 1000, // 30 days (DEM, SoilGrids)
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

export class StaleTtlCache {
  private readonly store = new Map<string, CacheEntry<unknown>>();
  private readonly maxEntries: number;

  constructor(maxEntries = 600) {
    this.maxEntries = maxEntries;
  }

  get<T>(key: string): CacheEntry<T> | undefined {
    return this.store.get(key) as CacheEntry<T> | undefined;
  }

  set<T>(key: string, value: T, ttlMs: number): CacheEntry<T> {
    if (this.store.size >= this.maxEntries && !this.store.has(key)) {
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

export const geoCache = new StaleTtlCache(600);
export const overpassSemaphore = new AsyncSemaphore(1);
export const nominatimSemaphore = new AsyncSemaphore(1);
