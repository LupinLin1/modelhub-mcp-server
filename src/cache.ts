export interface TtlCacheOptions {
  readonly ttlMs: number;
  readonly now?: () => number;
}

interface CacheEntry<T> {
  readonly value: T;
  readonly expiresAt: number;
}

export class TtlCache<T> {
  private readonly ttlMs: number;
  private readonly now: () => number;
  private entry: CacheEntry<T> | undefined;
  private inflight: Promise<T> | undefined;

  constructor(options: TtlCacheOptions) {
    this.ttlMs = Math.max(0, options.ttlMs);
    this.now = options.now ?? (() => Date.now());
  }

  get(): T | undefined {
    if (!this.entry) {
      return undefined;
    }
    if (this.now() >= this.entry.expiresAt) {
      this.entry = undefined;
      return undefined;
    }
    return this.entry.value;
  }

  set(value: T): void {
    if (this.ttlMs <= 0) {
      this.entry = undefined;
      return;
    }
    this.entry = {
      value,
      expiresAt: this.now() + this.ttlMs,
    };
  }

  clear(): void {
    this.entry = undefined;
    this.inflight = undefined;
  }

  async getOrLoad(
    loader: () => Promise<T>,
    options?: { readonly bypassCache?: boolean }
  ): Promise<T> {
    if (!options?.bypassCache) {
      const cached = this.get();
      if (cached !== undefined) {
        return cached;
      }
      if (this.inflight) {
        return this.inflight;
      }
    }

    const promise = loader()
      .then((value) => {
        this.set(value);
        return value;
      })
      .finally(() => {
        if (this.inflight === promise) {
          this.inflight = undefined;
        }
      });

    if (!options?.bypassCache) {
      this.inflight = promise;
    }
    return promise;
  }
}
