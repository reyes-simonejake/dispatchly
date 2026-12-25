/**
 * Database-backed checks that the fake-Prisma unit tests cannot make:
 *  - SEC-13: Postgres itself cancels a runaway statement (statement_timeout from DbContextService). PGlite does not
 *    enforce statement_timeout, so this runs only on a real PostgreSQL (the CI integration job) and is skipped on PGlite.
 *  - SEC-08: a production boot refuses a superuser, BYPASSRLS or table-owner login, and accepts dispatchly_api.
 * Needs DATABASE_URL at a migrated database, like rls.int.test.ts.
 */
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { Test } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../../src/app.module.js";
import { mapDatabaseError } from "../../src/common/db-errors.js";
import { loadConfig } from "../../src/config/env.js";
import { DbContextService } from "../../src/db/db-context.service.js";
import { dbLoginProblem, readDbLoginPowers } from "../../src/db/db-login.guard.js";
import { PrismaService } from "../../src/db/prisma.service.js";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("test:integration needs DATABASE_URL (see handoffs/2026-12-07-backend-to-qa.md)");

const owner = new PrismaClient({ datasources: { db: { url } } });
let onPglite = false;
let loginIsPrivileged = false;

beforeAll(async () => {
  const [v] = await owner.$queryRaw<Array<{ v: string; priv: boolean }>>`
    SELECT version() AS v,
           (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = session_user) AS priv`;
  onPglite = /pglite/i.test(v?.v ?? "");
  loginIsPrivileged = v?.priv === true;
});
afterAll(() => owner.$disconnect());

describe("SEC-13: statement_timeout is enforced by Postgres", () => {
  // Expected failure, found by the first run on real Postgres 16 (CI): the query is cancelled in time, but
  // mapDatabaseError() returns null for the resulting error, so the API would answer 500 instead of 503.
  // Backend: see handoffs/2026-12-07-qa-to-backend-statement-timeout-mapping.md. Remove `.fails` once fixed.
  it.fails("cancels a 3 s query after DB_TX_TIMEOUT_MS=1000 (SQLSTATE 57014 or the client-side timeout), well under 3 s", async (ctx) => {
    if (onPglite) ctx.skip(); // PGlite ignores statement_timeout: only a real Postgres can prove this
    const config = loadConfig({ NODE_ENV: "test", DATABASE_URL: url, JWT_ACCESS_SECRET: randomBytes(24).toString("hex"), JWT_REFRESH_SECRET: randomBytes(24).toString("hex"), REDIS_URL: process.env.REDIS_URL || "redis://localhost:6379", DB_TX_TIMEOUT_MS: "1000" });
    const prisma = new PrismaService(config);
    const db = new DbContextService(prisma, config);
    try {
      const started = Date.now();
      const err = await db
        .run({ companyId: "5ec00000-0000-4000-8000-0000000000ff", userId: "", role: "ADMIN", cityIds: [] }, (tx) => tx.$queryRaw`SELECT pg_sleep(3)::text`)
        .catch((e: unknown) => e);
      const elapsed = Date.now() - started;
      expect(mapDatabaseError(err)).toMatchObject({ status: 503 });
      expect(elapsed).toBeLessThan(2_500);
    } finally {
      await prisma.$disconnect();
    }
  });
});

describe("SEC-08: production boot refuses a superuser or BYPASSRLS login", () => {
  it("application init rejects when session_user is a superuser or has BYPASSRLS", async () => {
    expect(loginIsPrivileged, "this test needs a privileged DATABASE_URL login to be meaningful").toBe(true);
    const env = {
      NODE_ENV: "production",
      DATABASE_URL: url,
      JWT_ACCESS_SECRET: randomBytes(24).toString("hex"),
      JWT_REFRESH_SECRET: randomBytes(24).toString("hex"),
      REDIS_URL: (process.env.REDIS_URL || "redis://localhost:6379").replace(/^redis:/, "rediss:"),
      TRUST_PROXY: "1",
      STORAGE_SIGNING_SECRET: randomBytes(24).toString("hex"), // SEC-37: production needs a signing secret and an opt-in for the local store
      STORAGE_ALLOW_LOCAL_IN_PRODUCTION: "true",
      QUEUE_WORKER_ENABLED: "false",
    };
    const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
    Object.assign(process.env, env);
    try {
      const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
      const app = moduleRef.createNestApplication({ logger: false });
      try {
        await expect(app.init()).rejects.toThrow(/superuser|BYPASSRLS|owner/i);
      } finally {
        await app.close().catch(() => undefined);
      }
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it("accepts the dispatchly_api login and refuses the owner", async () => {
    const asApi = await readDbLoginPowers(owner, "dispatchly_api");
    expect(asApi).toEqual({ superuser: false, bypassRls: false, ownsTables: false });
    expect(dbLoginProblem(asApi)).toBeNull();
    expect(dbLoginProblem(await readDbLoginPowers(owner))).toMatch(/superuser/);
  });
});
