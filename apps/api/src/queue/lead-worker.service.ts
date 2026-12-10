import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { type Job, Worker } from "bullmq";
import { Redis } from "ioredis";
import { LeadJobProcessor } from "../routing/lead-jobs.processor.js";
import { APP_CONFIG, type AppConfig } from "../config/config.module.js";
import { LEAD_QUEUE } from "./queue.port.js";

/**
 * Consumes the lead queue inside the API process when QUEUE_WORKER_ENABLED=true (set it false to run API-only).
 * The worker connection must have maxRetriesPerRequest null, or a Redis blip would stop it for good.
 * All database work goes through DbContextService.runAsSystem(companyId) in RoutingService, so the app role and
 * RLS still apply: the worker is SYSTEM for one company at a time, never a superuser.
 * Shutdown closes the worker first so an in-flight job finishes before the process exits.
 */
@Injectable()
export class LeadWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(LeadWorker.name);
  private connection: Redis | null = null;
  private worker: Worker | null = null;

  constructor(
    private readonly processor: LeadJobProcessor,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.QUEUE_WORKER_ENABLED) {
      this.log.log("Queue worker disabled (QUEUE_WORKER_ENABLED=false)");
      return;
    }
    this.connection = new Redis(this.config.REDIS_URL, { maxRetriesPerRequest: null, connectTimeout: 5_000, enableReadyCheck: true });
    this.connection.on("error", (err: Error) => this.log.warn(`Redis worker error: ${err.name}`));
    this.worker = new Worker(LEAD_QUEUE, (job: Job) => this.processor.handle(job.name, job.data), {
      connection: this.connection,
      prefix: this.config.QUEUE_PREFIX,
      concurrency: 4,
    });
    this.worker.on("failed", (job, err) => this.log.warn(`job ${job?.name ?? "?"} ${job?.id ?? "?"} failed (attempt ${job?.attemptsMade ?? "?"}): ${err.name}`));
    this.worker.on("stalled", (jobId) => this.log.warn(`job ${jobId} stalled`));
    this.worker.on("error", (err) => this.log.warn(`worker error: ${err.name}`));
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close().catch(() => undefined);
    this.connection?.disconnect();
  }
}
