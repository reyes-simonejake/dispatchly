import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown, type OnModuleDestroy } from "@nestjs/common";
import { type Job, Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import { APP_CONFIG, type AppConfig } from "../config/config.module.js";
import { PAYMENT_MESSAGE, PAYMENT_QUEUE, PaymentMessageData, PaymentMessagesService } from "./payment-message.js";
import { PaymentSweeper } from "./payment-sweeper.service.js";

/** The queue's repeatable job (docs/PAYMENTS.md §6 step 5). */
export const SWEEP_LINKS_JOB = "payments:sweep-links";
/** BullMQ scheduler ids may not contain ":". */
export const SWEEP_LINKS_SCHEDULER = "payments-sweep-links";
/** Every 15 minutes, in UTC (never server local time). */
export const SWEEP_LINKS_REPEAT = { pattern: "*/15 * * * *", tz: "UTC" } as const;
export const SWEEP_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: "exponential", delay: 30_000 },
  removeOnComplete: { age: 24 * 3_600, count: 200 },
  removeOnFail: { age: 7 * 24 * 3_600 },
} as const;
/** Wait before registering the schedule again when Redis was not reachable at boot. */
export const REGISTER_RETRY_MS = 30_000;

/**
 * Registers the payment sweep and consumes it in this process when QUEUE_WORKER_ENABLED=true. The sweep carries no data (it takes no
 * ids); a message job carries two ids. The worker connection has maxRetriesPerRequest null (a Redis blip must not stop it); concurrency 1, so two sweeps never overlap on
 * one instance (and every database step is idempotent and SKIP LOCKED, so two instances are safe too).
 */
@Injectable()
export class PaymentWorker implements OnApplicationBootstrap, OnModuleDestroy, OnApplicationShutdown {
  private readonly log = new Logger(PaymentWorker.name);
  private producer: Redis | null = null;
  private queue: Queue | null = null;
  private connection: Redis | null = null;
  private worker: Worker | null = null;
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(
    private readonly sweeper: PaymentSweeper,
    private readonly messages: PaymentMessagesService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.QUEUE_WORKER_ENABLED) return;
    this.connection = new Redis(this.config.REDIS_URL, { maxRetriesPerRequest: null, connectTimeout: 5_000, enableReadyCheck: true });
    this.connection.on("error", (err: Error) => this.log.warn(`Redis worker error: ${err.name}`));
    this.worker = new Worker(PAYMENT_QUEUE, (job: Job) => this.handle(job.name, job.data), { connection: this.connection, prefix: this.config.QUEUE_PREFIX, concurrency: 1 });
    this.worker.on("failed", (job, err) => this.log.warn(`job ${job?.name ?? "?"} failed (attempt ${job?.attemptsMade ?? "?"}): ${err.name}`));
    this.worker.on("stalled", (jobId) => this.log.warn(`job ${jobId} stalled`));
    this.worker.on("error", (err) => this.log.warn(`worker error: ${err.name}`));
    void this.register();
  }

  async handle(name: string, data: unknown): Promise<void> {
    if (name === PAYMENT_MESSAGE) {
      const d = PaymentMessageData.parse(data);
      await this.messages.write(d.companyId, d.paymentId);
      return;
    }
    if (name !== SWEEP_LINKS_JOB) return;
    await this.sweeper.run(new Date());
    await this.messages.catchUp();
  }

  /** Idempotent: upserts the one scheduler. Retries in the background until Redis answers; boot never waits on it. */
  async register(): Promise<boolean> {
    try {
      this.producer ??= new Redis(this.config.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 2, connectTimeout: 3_000 });
      this.producer.on("error", (err: Error) => this.log.warn(`Redis producer error: ${err.name}`));
      this.queue ??= new Queue(PAYMENT_QUEUE, { connection: this.producer, prefix: this.config.QUEUE_PREFIX, defaultJobOptions: SWEEP_JOB_OPTIONS });
      await this.queue.upsertJobScheduler(SWEEP_LINKS_SCHEDULER, SWEEP_LINKS_REPEAT, { name: SWEEP_LINKS_JOB, data: {}, opts: SWEEP_JOB_OPTIONS });
      return true;
    } catch (err) {
      this.log.warn(`payment sweep not scheduled yet: ${err instanceof Error ? err.name : "error"}; retrying`);
      if (!this.stopped) {
        this.timer = setTimeout(() => void this.register(), REGISTER_RETRY_MS);
        this.timer.unref();
      }
      return false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.worker?.close().catch(() => undefined);
    this.connection?.disconnect();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.queue?.close().catch(() => undefined);
    this.producer?.disconnect();
  }
}
