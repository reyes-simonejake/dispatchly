import { Inject, Injectable, type OnModuleDestroy } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { APP_CONFIG, type AppConfig } from "../config/config.module.js";

/**
 * The single Prisma client. Do NOT query through it directly from feature code: RLS context is only set inside
 * DbContextService.run(). Connects lazily so /health stays up while the database is down.
 * Prisma's own logging is off: its error text can include query arguments (personal data).
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    super({ datasources: { db: { url: config.DATABASE_URL } }, errorFormat: "minimal", log: [] });
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
