/**
 * Database-backed checks that the fake-Prisma unit tests cannot make:
 *  - SEC-13: Postgres itself cancels a runaway statement (statement_timeout from DbContextService). PGlite does not
 *    enforce statement_timeout, so this runs only on a real PostgreSQL (the CI integration job) and is skipped on PGlite.
 *  - SEC-08: a production boot refuses a superuser / BYPASSRLS login. NOT IMPLEMENTED YET (backend), so it is an
 *    expected failure (it.fails) with the handoff in handoffs/2026-12-07-qa-to-backend-sec08-boot-check.md.
 *    When backend ships the check this test starts "unexpectedly passing": delete `.fails`.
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
    const config = loadConfig({ NODE_ENV: "test", DATABASE_URL: url, JWT_ACCESS_SECRET: randomBytes(24).toString("hex"), JWT_REFRESH_SECRET: randomBytes(24).toString("hex"), REDIS_URL: "redis://localhost:6379", DB_TX_TIMEOUT_MS: "1000" });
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
  // Expected failure until backend adds the boot check (the integration DB logs in as the owner/superuser).
  it.fails("application init rejects when session_user is a superuser or has BYPASSRLS", async () => {
    expect(loginIsPrivileged, "this test needs a privileged DATABASE_URL login to be meaningful").toBe(true);
    const keys = ["NODE_ENV", "DATABASE_URL", "JWT_ACCESS_SECRET", "TRUST_PROXY"] as const;
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    process.env.NODE_ENV = "production";
    process.env.DATABASE_URL = url;
    process.env.JWT_ACCESS_SECRET = randomBytes(24).toString("hex");
    process.env.TRUST_PROXY = "1";
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const app = moduleRef.createNestApplication({ logger: false });
    try {
      await expect(app.init()).rejects.toThrow(/superuser|BYPASSRLS|owner/i);
    } finally {
      await app.close().catch(() => undefined);
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  });
});
