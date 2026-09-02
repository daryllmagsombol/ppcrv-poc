import { Injectable, OnModuleDestroy, OnModuleInit, Logger } from '@nestjs/common';
import Redis from 'ioredis';
import type { GeoStatusData, VoteShareData } from './redis.types';

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private readonly client: Redis | null = null;
  private subscriber: Redis | null = null;
  private subscriberPromise: Promise<void> | null = null;
  private destroyed = false;
  private readonly changeHandlers = new Set<(version: number | null) => void>();

  constructor() {
    const url = process.env.REDIS_URL;
    if (url) {
      this.client = new Redis(url, {
        maxRetriesPerRequest: 3,
        retryStrategy(times) {
          if (times > 3) return null;
          return Math.min(times * 200, 2000);
        },
        lazyConnect: true,
      });
      this.client.on('error', (err) =>
        this.logger.warn(`Redis connection error: ${err.message}`),
      );
      this.logger.log('Redis client created (will connect lazily)');
    } else {
      this.logger.warn('REDIS_URL not set — analytics will use DuckDB fallback');
    }
  }

  onModuleInit() {
    // No async work here — lazyConnect + ensureClient handle connection on first use.
  }

  /** True when Redis is configured and connected. */
  async isAvailable(): Promise<boolean> {
    if (!this.client) return false;
    try {
      await this.ensureClient();
      await this.client.ping();
      return true;
    } catch {
      return false;
    }
  }

  /** Ensure connection before first use. */
  private async ensureClient(): Promise<Redis | null> {
    if (!this.client) return null;
    if (this.client.status !== 'ready' && this.client.status !== 'connect') {
      try {
        await this.client.connect();
      } catch {
        return null;
      }
    }
    return this.client;
  }

  // --- Geography Status ---

  async hgetallGeoStatus(key: string): Promise<Record<string, GeoStatusData>> {
    const c = await this.ensureClient();
    if (!c) return {};
    const raw = await c.hgetall(key);
    const result: Record<string, GeoStatusData> = {};
    for (const [name, json] of Object.entries(raw)) {
      try {
        result[name] = JSON.parse(json);
      } catch {
        this.logger.warn(`Failed to parse geo status for key "${key}" field "${name}"`);
      }
    }
    return result;
  }

  // --- Vote Share ---

  async getVoteShare(key: string): Promise<VoteShareData | null> {
    const c = await this.ensureClient();
    if (!c) return null;
    const raw = await c.get(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      this.logger.warn(`Failed to parse vote share for key "${key}"`);
      return null;
    }
  }

  // --- Contests ---

  async hgetallContests(): Promise<Record<string, string>> {
    const c = await this.ensureClient();
    if (!c) return {};
    return await c.hgetall('analytics:contests');
  }

  // --- Results Cache ---

  async getCachedResult(key: string): Promise<unknown> {
    const c = await this.ensureClient();
    if (!c) return null;
    const raw = await c.get(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      this.logger.warn(`Failed to parse cached result for key "${key}"`);
      return null;
    }
  }

  async setCachedResult(key: string, value: any, ttlSeconds: number): Promise<void> {
    const c = await this.ensureClient();
    if (!c) return;
    await c.set(key, JSON.stringify(value), 'EX', ttlSeconds);
  }

  async getResultsVersion(): Promise<number> {
    const c = await this.ensureClient();
    if (!c) return 1;
    const raw = await c.get('results:version');
    if (!raw) return 1;
    return Number.parseInt(raw, 10);
  }

  // --- Results change pub/sub (SSE push) ---

  /**
   * Register a handler invoked when the ETL publishes `results:changed`.
   * Returns an unsubscribe function. Uses a dedicated duplicate connection —
   * subscriber-mode connections cannot run GET/SET.
   */
  subscribeToResultsChanged(handler: (version: number | null) => void): () => void {
    this.changeHandlers.add(handler);
    void this.ensureSubscriber();
    return () => {
      this.changeHandlers.delete(handler);
    };
  }

  private ensureSubscriber(): Promise<void> {
    if (!this.client) return Promise.resolve();
    if (!this.subscriberPromise) {
      this.subscriberPromise = this.connectSubscriber().catch((err: unknown) => {
        this.logger.warn(
          `Redis subscriber unavailable: ${(err as Error).message} — SSE push disabled, clients fall back to polling`,
        );
        this.subscriberPromise = null; // allow retry on next subscriber
      });
    }
    return this.subscriberPromise;
  }

  private async connectSubscriber(): Promise<void> {
    if (!this.client) return;
    if (this.client.status !== 'ready' && this.client.status !== 'connect') {
      await this.client.connect();
    }
    const sub = this.client.duplicate();
    sub.on('error', (err: Error) =>
      this.logger.warn(`Redis subscriber error: ${err.message}`),
    );
    sub.on('message', (channel: string, message: string) => {
      if (channel !== 'results:changed') return;
      const parsed = Number.parseInt(message, 10);
      const version = Number.isNaN(parsed) ? null : parsed;
      for (const handler of this.changeHandlers) handler(version);
    });
    sub.on('end', () => {
      if (this.destroyed) return;
      if (this.subscriber !== sub) return;
      this.subscriber = null;
      this.subscriberPromise = null;
      if (this.changeHandlers.size > 0) void this.ensureSubscriber();
    });
    try {
      await sub.subscribe('results:changed');
    } catch (err) {
      try {
        await sub.quit();
      } catch {
        sub.disconnect();
      }
      throw err;
    }
    this.subscriber = sub;
  }

  // --- ETL dashboard (generic reads) ---

  async hgetallRaw(key: string): Promise<Record<string, string>> {
    const c = await this.ensureClient();
    if (!c) return {};
    return await c.hgetall(key);
  }

  async lrangeRaw(key: string, start: number, stop: number): Promise<string[]> {
    const c = await this.ensureClient();
    if (!c) return [];
    return await c.lrange(key, start, stop);
  }

  async onModuleDestroy() {
    this.destroyed = true;
    if (this.subscriber) {
      try {
        await this.subscriber.quit();
      } catch {
        // Subscriber already gone — ignore; the process is exiting.
      }
    }
    if (this.client) {
      await this.client.quit();
    }
  }
}