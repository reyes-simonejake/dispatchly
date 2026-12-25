import type { INestApplication } from "@nestjs/common";
import { Test, type TestingModuleBuilder } from "@nestjs/testing";
import { AppModule } from "../../src/app.module.js";
import { configureApp } from "../../src/setup-app.js";
import { APP_CONFIG, type AppConfig } from "../../src/config/config.module.js";
import { QUOTE_MESSAGE_PORT } from "../../src/quotes/quote-message.js";
import { FakeQuoteMessages } from "./fake-queue.js";
import { DB_URL, F, randomSecret } from "./support.js";

/** Read once: a test that overrides REDIS_URL for one app must not leak it into the next boot. Never assume the local default is free to use. */
const BASE_REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379";

/** Boots the real AppModule against the real (test) database, the way main.ts does. No Redis unless a test asks for a worker. */
/** The recording stand-in for the quote-message queue (no Redis). Tests read `quoteMessages.jobs` and run the job by hand with `QuotesService.writeSentMessage`. */
export const quoteMessages = new FakeQuoteMessages();

export async function bootApp(
  customise: (b: TestingModuleBuilder) => TestingModuleBuilder = (b) => b,
  env: Record<string, string> = {},
): Promise<{ app: INestApplication; config: AppConfig; close: () => Promise<void> }> {
  Object.assign(process.env, {
    NODE_ENV: "test",
    // SEC-08: CI and local runs may point the API under test at the least-privileged login; fixtures stay on the owner.
    DATABASE_URL: process.env.API_DATABASE_URL || DB_URL!,
    JWT_ACCESS_SECRET: randomSecret(),
    JWT_REFRESH_SECRET: randomSecret(),
    REDIS_URL: BASE_REDIS_URL,
    QUEUE_WORKER_ENABLED: "false",
    // Per-process counters unless a test asks for the shared Redis ones: most suites need no Redis.
    RATE_LIMIT_STORE: "memory",
    LOGIN_DEFAULT_COMPANY_SLUG: F.slug,
    ...env,
  });
  const moduleRef = await customise(Test.createTestingModule({ imports: [AppModule] }).overrideProvider(QUOTE_MESSAGE_PORT).useValue(quoteMessages)).compile();
  const app = moduleRef.createNestApplication({ logger: false });
  const config = app.get<AppConfig>(APP_CONFIG);
  configureApp(app, config);
  await app.init();
  return { app, config, close: () => app.close() };
}
