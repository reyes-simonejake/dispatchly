import { Inject, Injectable, Logger, type OnApplicationShutdown } from "@nestjs/common";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { APP_CONFIG, type AppConfig } from "../config/config.module.js";
import {
  LEAD_QUEUE,
  type QueuePort,
  ROUTE_LEAD,
  type RouteLeadData,
  routeJobId,
  SLA_CHECK,
  SLA_SWEEP,
  slaDelayMs,
  slaJobId,
  SWEEP_EVERY_MS,
  sweepSchedulerId,
} from "./queue.port.js";

/** A producer call that cannot reach Redis fails after this long instead of hanging the HTTP request. */
const ENQUEUE_TIMEOUT_MS = 3_000;

/** Job defaults: retries with exponential backoff; completed jobs expire, failed ones stay a week as the dead-letter set. */
export const DEFAULT_JOB_OPTIONS = {
  attempts: 5,
  backoff: { type: "exponential", delay: 2_000 },
  removeOnComplete: { age: 3_600, count: 1_000 },
  removeOnFail: { age: 7 * 24 * 3_600 },
} as const;

/**
 * The BullMQ producer. Connects lazily, so the API boots (and /health answers) while Redis is down; the first
 * enqueue then fails fast. The connection is a producer connection: few retries, so a request is never held up.
 * Workers use their own connection (maxRetriesPerRequest null) in LeadWorker.
 */
@Injectable()
export class BullQueueService implements QueuePort, OnApplicationShutdown {
  private readonly log = new Logger(BullQueueService.name);
  private connection: Redis | null = null;
  private queue: Queue | null = null;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  private getQueue(): Queue {
    if (!this.queue) {
      this.connection = new Redis(this.config.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 2, connectTimeout: 3_000, enableReadyCheck: true });
      this.connection.on("error", (err: Error) => this.log.warn(`Redis producer error: ${err.name}`));
      this.queue = new Queue(LEAD_QUEUE, { connection: this.connection, prefix: this.config.QUEUE_PREFIX, defaultJobOptions: DEFAULT_JOB_OPTIONS });
      this.queue.on("error", (err: Error) => this.log.warn(`Queue error: ${err.name}`));
    }
    return this.queue;
  }

  private async withTimeout<T>(work: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("queue timeout")), ENQUEUE_TIMEOUT_MS);
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer);
      work.catch(() => undefined);
    }
  }

  async enqueueRoute(data: RouteLeadData): Promise<void> {
    await this.withTimeout(this.getQueue().add(ROUTE_LEAD, data, { jobId: routeJobId(data.leadId) }));
  }

  async scheduleSlaCheck(data: { companyId: string; leadId: string; dueAt: Date }): Promise<void> {
    const dueAtMs = data.dueAt.getTime();
    await this.withTimeout(
      this.getQueue().add(
        SLA_CHECK,
        { companyId: data.companyId, leadId: data.leadId, dueAtMs },
        { jobId: slaJobId(data.leadId, dueAtMs), delay: slaDelayMs(data.dueAt, new Date()) },
      ),
    );
  }

  async ensureSweeper(companyId: string): Promise<void> {
    await this.withTimeout(
      this.getQueue().upsertJobScheduler(sweepSchedulerId(companyId), { every: SWEEP_EVERY_MS }, { name: SLA_SWEEP, data: { companyId } }),
    );
  }

  /** Readiness helper for tests and ops: can we talk to Redis right now? */
  async ping(): Promise<boolean> {
    try {
      await this.withTimeout(this.getQueue().waitUntilReady());
      return true;
    } catch {
      return false;
    }
  }

  /** Closed on application shutdown, i.e. AFTER the worker drained: an in-flight job can still schedule its follow-up. */
  async onApplicationShutdown(): Promise<void> {
    await this.queue?.close().catch(() => undefined);
    this.connection?.disconnect();
  }
}
