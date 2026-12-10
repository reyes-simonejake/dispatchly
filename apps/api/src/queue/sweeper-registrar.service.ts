import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config/config.module.js";
import { DbContextService } from "../db/db-context.service.js";
import { QUEUE_PORT, type QueuePort } from "./queue.port.js";

/** Wait before trying again when the database or Redis was not reachable. */
export const SWEEPER_RETRY_MS = 30_000;

/**
 * At boot, makes sure every company has its repeating SLA sweep, so overdue leads are picked up after a restart or a
 * flushed Redis without waiting for a new lead. Runs in the background (boot never waits on Redis) and retries until
 * every company is registered. Only where the queue worker runs. A company created later gets its sweep from its first
 * routed lead.
 */
@Injectable()
export class SweeperRegistrar implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(SweeperRegistrar.name);
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(
    private readonly db: DbContextService,
    @Inject(QUEUE_PORT) private readonly queue: QueuePort,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.QUEUE_WORKER_ENABLED) void this.registerAll();
  }

  /** One pass; schedules another when anything failed. */
  async registerAll(): Promise<{ registered: number; failed: number }> {
    const result = { registered: 0, failed: 0 };
    try {
      for (const companyId of await this.db.listCompanyIds()) {
        if (this.stopped) return result;
        try {
          await this.queue.ensureSweeper(companyId);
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
      this.log.warn(`SLA sweeper registration incomplete (${result.registered} ok, ${result.failed} failed); retrying`);
      this.timer = setTimeout(() => void this.registerAll(), SWEEPER_RETRY_MS);
      this.timer.unref();
    } else if (result.registered > 0) {
      this.log.log(`SLA sweeper registered for ${result.registered} companies`);
    }
    return result;
  }

  onModuleDestroy(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }
}
