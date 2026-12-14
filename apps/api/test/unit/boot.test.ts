import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AppModule } from "../../src/app.module.js";
import { APP_CONFIG, type AppConfig } from "../../src/config/config.module.js";
import { PrismaService } from "../../src/db/prisma.service.js";
import { configureApp } from "../../src/setup-app.js";
import { createFakePrisma } from "./fake-prisma.js";

const STRONG = "boot-test-secret-q7Lw0pZ3rT9vB2nX5cK8";
const KEYS = ["NODE_ENV", "DATABASE_URL", "JWT_ACCESS_SECRET", "OPENAPI_ENABLED", "TRUST_PROXY", "REDIS_URL", "STORAGE_SIGNING_SECRET", "STORAGE_ALLOW_LOCAL_IN_PRODUCTION"] as const;

/** SEC-06: the whole application (not only loadConfig) refuses to start with an unsafe environment. */
describe("application boot (SEC-06)", () => {
  const saved: Partial<Record<(typeof KEYS)[number], string | undefined>> = {};
  beforeEach(() => {
    for (const k of KEYS) saved[k] = process.env[k];
    for (const k of KEYS) delete process.env[k];
    process.env.DATABASE_URL = "postgresql://unit@localhost:1/none";
    process.env.REDIS_URL = "rediss://cache.example.test:6379";
  });
  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  const boot = () => Test.createTestingModule({ imports: [AppModule] }).overrideProvider(PrismaService).useValue(createFakePrisma().prisma).compile();

  it("refuses to boot with NODE_ENV unset and the placeholder secret", async () => {
    process.env.JWT_ACCESS_SECRET = "change-me";
    await expect(boot()).rejects.toThrow(/NODE_ENV[\s\S]*JWT_ACCESS_SECRET|JWT_ACCESS_SECRET[\s\S]*NODE_ENV/);
  });

  it("refuses to boot with NODE_ENV unset even with a strong secret", async () => {
    process.env.JWT_ACCESS_SECRET = STRONG;
    await expect(boot()).rejects.toThrow(/NODE_ENV/);
  });

  it("refuses to boot with TRUST_PROXY=true (X-Forwarded-For would be client-controlled)", async () => {
    process.env.NODE_ENV = "production";
    process.env.JWT_ACCESS_SECRET = STRONG;
    process.env.TRUST_PROXY = "true";
    await expect(boot()).rejects.toThrow(/TRUST_PROXY/);
  });

  it("refuses to boot in development with the placeholder secret", async () => {
    process.env.NODE_ENV = "development";
    process.env.JWT_ACCESS_SECRET = "change-me";
    await expect(boot()).rejects.toThrow(/JWT_ACCESS_SECRET/);
  });

  it("boots in production with a strong secret and does NOT serve /docs", async () => {
    process.env.NODE_ENV = "production";
    process.env.JWT_ACCESS_SECRET = STRONG;
    process.env.TRUST_PROXY = "1";
    process.env.STORAGE_SIGNING_SECRET = "boot-test-storage-m4Hs8dQ1vY6kE0wJ3uR7";
    process.env.STORAGE_ALLOW_LOCAL_IN_PRODUCTION = "true";
    const app = (await boot()).createNestApplication({ logger: false });
    configureApp(app, app.get<AppConfig>(APP_CONFIG));
    await app.init();
    try {
      expect(app.getHttpAdapter().getInstance().get("trust proxy")).toBe(1); // SEC-15: from config, not hard-coded
      for (const path of ["/docs", "/docs/openapi.json"]) {
        const res = await request(app.getHttpServer()).get(path);
        expect(res.status, path).toBe(404);
        expect(res.body.paths).toBeUndefined();
      }
    } finally {
      await app.close();
    }
  });
});
