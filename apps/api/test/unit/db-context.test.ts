import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config/env.js";
import { AuditService } from "../../src/db/audit.service.js";
import { DbContextService } from "../../src/db/db-context.service.js";
import type { PrismaService } from "../../src/db/prisma.service.js";
import { createFakePrisma } from "./fake-prisma.js";

const COMPANY = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const CITY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const config = loadConfig({ NODE_ENV: "test", DATABASE_URL: "postgresql://x@localhost/x", JWT_ACCESS_SECRET: "unit-test-secret-0123456789abcdef" });

function setup() {
  const fake = createFakePrisma();
  const db = new DbContextService(fake.prisma as unknown as PrismaService, config);
  return { ...fake, db };
}

describe("DbContextService.run", () => {
  it("switches role, then sets the four transaction-local variables, then runs the work", async () => {
    const { db, calls, prisma } = setup();
    const result = await db.run({ companyId: COMPANY, userId: USER, role: "CITY_MANAGER", cityIds: [CITY] }, async () => {
      calls.push({ kind: "work" });
      return 42;
    });
    expect(result).toBe(42);
    expect(calls.map((c) => c.kind)).toEqual(["unsafe", "raw", "work"]);
    expect(calls[0]!.sql).toBe('SET LOCAL ROLE "dispatchly_app"');
    expect(calls[1]!.sql).toMatch(/set_config\('app\.company_id', \?, true\).*set_config\('app\.user_id', \?, true\).*set_config\('app\.role', \?, true\).*set_config\('app\.city_ids', \?, true\)/s);
    // Values are bind parameters, never interpolated into SQL text.
    expect(calls[1]!.values).toEqual([COMPANY, USER, "CITY_MANAGER", CITY]);
    expect(prisma.$transaction.mock.calls[0]![1]).toMatchObject({ timeout: config.DB_TX_TIMEOUT_MS });
  });

  it("runAsSystem sets SYSTEM with no user and no cities", async () => {
    const { db, calls } = setup();
    await db.runAsSystem(COMPANY, async () => undefined);
    expect(calls[1]!.values).toEqual([COMPANY, "", "SYSTEM", ""]);
  });

  it("refuses an invalid context before touching the database", async () => {
    const { db, prisma } = setup();
    await expect(db.run({ companyId: "x", userId: USER, role: "ADMIN", cityIds: [] }, async () => 1)).rejects.toThrow(/Invalid DB session context/);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("exposes tx/context only inside run, and refuses nesting", async () => {
    const { db, tx } = setup();
    expect(() => db.tx).toThrow(/No DB context/);
    await db.run({ companyId: COMPANY, userId: USER, role: "STAFF", cityIds: [CITY] }, async () => {
      expect(db.tx).toBe(tx);
      expect(db.context.role).toBe("STAFF");
      await expect(db.runAsSystem(COMPANY, async () => 1)).rejects.toThrow(/Nested DB context/);
    });
    expect(() => db.tx).toThrow(/No DB context/);
  });

  it("propagates errors from the work (so Prisma rolls back)", async () => {
    const { db } = setup();
    await expect(db.runAsSystem(COMPANY, async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
  });

  it("ping reports false when the probe fails", async () => {
    const { db, prisma } = setup();
    expect(await db.ping()).toBe(true);
    prisma.$transaction.mockRejectedValueOnce(new Error("ECONNREFUSED"));
    expect(await db.ping()).toBe(false);
  });
});

describe("AuditService", () => {
  it("writes the audit row in the current transaction with actor and company from the context", async () => {
    const { db, tx } = setup();
    const audit = new AuditService(db);
    await db.run({ companyId: COMPANY, userId: USER, role: "CITY_MANAGER", cityIds: [CITY] }, () =>
      audit.record({ action: "UPDATE", entity: "lead", entityId: "lead-1", cityId: CITY, before: { status: "NEW" }, after: { status: "ASSIGNED" } }),
    );
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ companyId: COMPANY, actorId: USER, cityId: CITY, action: "UPDATE", entity: "lead", entityId: "lead-1" }),
      }),
    );
  });

  it("requires a reason for OVERRIDE and refuses to run outside a transaction", async () => {
    const { db } = setup();
    const audit = new AuditService(db);
    await expect(db.runAsSystem(COMPANY, () => audit.record({ action: "OVERRIDE", entity: "lead", entityId: "1" }))).rejects.toThrow(/reason/);
    await expect(audit.record({ action: "CREATE", entity: "lead", entityId: "1" })).rejects.toThrow(/No DB context/);
  });
});
