import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { Uuid } from "@dispatchly/shared";
import { type Job, Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import { z } from "zod";
import { APP_CONFIG, type AppConfig } from "../config/config.module.js";
import { DbContextService } from "../db/db-context.service.js";
import { QUOTE_MESSAGE, QuoteMessageData } from "./quote-message.js";
import { QuotesService } from "./quotes.service.js";

/** The queue for quote work. Separate from the lead queue so each can be paused, sized and retried on its own. */
export const QUOTE_QUEUE = "quote-jobs";
export const QUOTE_SWEEP = "quote-sweep";
/** How often each company's expiry sweep runs (a quote may stay SENT up to this long past its date; the public page already reads it as expired). */
export const QUOTE_SWEEP_EVERY_MS = 5 * 60_000;
/** Wait before registering again when the database or Redis was not reachable. */
export const QUOTE_SWEEP_RETRY_MS = 30_000;

/** Job payloads carry ids only. */
export const QuoteSweepData = z.object({ companyId: Uuid });

export const quoteSweepSchedulerId = (companyId: string) => `quote_sweep_${companyId}`;

/** What a worker does with a quote job. A plain class (no BullMQ types) so it is tested without Redis. Idempotent: a repeat finds nothing to expire. */
@Injectable()
export class QuoteExpiryProcessor {
  constructor(private readonly quotes: QuotesService) {}

  async handle(name: string, data: unknown, now: Date = new Date()): Promise<{ expired: number } | { logged: boolean }> {
    if (name === QUOTE_MESSAGE) {
      const d = QuoteMessageData.parse(data);
      return { logged: await this.quotes.writeSentMessage(d.companyId, d.quoteId, now) };
    }
    if (name !== QUOTE_SWEEP) throw new Error(`Unknown job ${name}`);
    const { companyId } = QuoteSweepData.parse(data);
    return { expired: await this.quotes.expireDue(companyId, now) };
  }
}

/**
 * Runs the quote expiry sweep when QUEUE_WORKER_ENABLED=true: registers one repeating job per company at boot (retrying until every company
 * is registered, in the background so boot never waits on Redis) and consumes it. Retries use exponential backoff; the worker closes first on
 * shutdown so a running sweep finishes. All database work goes through runAsSystem(companyId): the app role and RLS still apply.
 */
@Injectable()
export class QuoteExpiryWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(QuoteExpiryWorker.name);
  private producerConnection: Redis | null = null;
  private workerConnection: Redis | null = null;
  private queue: Queue | null = null;
  private worker: Worker | null = null;
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(
    private readonly processor: QuoteExpiryProcessor,
    private readonly db: DbContextService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.QUEUE_WORKER_ENABLED) return;
    this.workerConnection = new Redis(this.config.REDIS_URL, { maxRetriesPerRequest: null, connectTimeout: 5_000, enableReadyCheck: true });
    this.workerConnection.on("error", (err: Error) => this.log.warn(`Redis worker error: ${err.name}`));
    this.worker = new Worker(QUOTE_QUEUE, (job: Job) => this.processor.handle(job.name, job.data), { connection: this.workerConnection, prefix: this.config.QUEUE_PREFIX, concurrency: 1 });
    this.worker.on("failed", (job, err) => this.log.warn(`job ${job?.name ?? "?"} failed (attempt ${job?.attemptsMade ?? "?"}): ${err.name}`));
    this.worker.on("stalled", (jobId) => this.log.warn(`job ${jobId} stalled`));
    this.worker.on("error", (err) => this.log.warn(`worker error: ${err.name}`));
    void this.registerAll();
  }

  private getQueue(): Queue {
    if (!this.queue) {
      this.producerConnection = new Redis(this.config.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 2, connectTimeout: 3_000, enableReadyCheck: true });
      this.producerConnection.on("error", (err: Error) => this.log.warn(`Redis producer error: ${err.name}`));
      this.queue = new Queue(QUOTE_QUEUE, {
        connection: this.producerConnection,
        prefix: this.config.QUEUE_PREFIX,
        defaultJobOptions: { attempts: 5, backoff: { type: "exponential", delay: 2_000 }, removeOnComplete: { age: 3_600, count: 100 }, removeOnFail: { age: 7 * 24 * 3_600 } },
      });
      this.queue.on("error", (err: Error) => this.log.warn(`Queue error: ${err.name}`));
    }
    return this.queue;
  }

  /** Idempotent: one repeating scheduler per company (a fixed scheduler id). */
  async ensureCompany(companyId: string): Promise<void> {
    await this.getQueue().upsertJobScheduler(quoteSweepSchedulerId(companyId), { every: QUOTE_SWEEP_EVERY_MS }, { name: QUOTE_SWEEP, data: { companyId } });
  }

  async registerAll(): Promise<{ registered: number; failed: number }> {
    const result = { registered: 0, failed: 0 };
    try {
      for (const companyId of await this.db.listCompanyIds()) {
        if (this.stopped) return result;
        try {
          await this.ensureCompany(companyId);
          result.registered += 1;
        } catch {
          result.failed += 1;
        }
      }
    } catch (err) {
      result.failed += 1;
      this.log.warn(`could not list companies: ${err instanceof Error ? err.name : "error"}`);
    }
    if (result.failed > 0 && !this.stopped) {
      this.timer = setTimeout(() => void this.registerAll(), QUOTE_SWEEP_RETRY_MS);
      this.timer.unref();
    }
    return result;
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.worker?.close().catch(() => undefined);
    await this.queue?.close().catch(() => undefined);
    this.workerConnection?.disconnect();
    this.producerConnection?.disconnect();
  }
}
