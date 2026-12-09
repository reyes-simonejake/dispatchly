/**
 * RLS integration test: real Postgres, real migrations, the real DbContextService.
 * Needs DATABASE_URL pointing at a MIGRATED database whose login is the owner/superuser (local compose or CI service)
 * and may `SET ROLE dispatchly_app`. Fixtures use their own company and are removed afterwards.
 * Run: pnpm services:up && pnpm --filter @dispatchly/db migrate:deploy && pnpm --filter @dispatchly/api test:integration
 */
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mapDatabaseError } from "../../src/common/db-errors.js";
import { loadConfig } from "../../src/config/env.js";
import { AuditService } from "../../src/db/audit.service.js";
import { DbPrincipalValidator } from "../../src/auth/principal-validator.js";
import { DbContextService } from "../../src/db/db-context.service.js";
import { PrismaService } from "../../src/db/prisma.service.js";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("test:integration needs DATABASE_URL (see handoffs/2026-12-07-backend-to-qa.md)");

const ids = {
  company: "0e000000-0000-4000-8000-000000000001",
  otherCompany: "0e000000-0000-4000-8000-000000000002",
  cityA: "0e000000-0000-4000-8000-0000000000a1",
  cityB: "0e000000-0000-4000-8000-0000000000b1",
  service: "0e000000-0000-4000-8000-000000000051",
  managerA: "0e000000-0000-4000-8000-0000000000c1",
  sub: "0e000000-0000-4000-8000-0000000000d1",
  leadA: "0e000000-0000-4000-8000-0000000000e1",
  leadB: "0e000000-0000-4000-8000-0000000000e2",
};

const owner = new PrismaClient({ datasources: { db: { url } } });
const config = loadConfig({ NODE_ENV: "test", DATABASE_URL: url, JWT_ACCESS_SECRET: randomBytes(24).toString("hex"), JWT_REFRESH_SECRET: randomBytes(24).toString("hex"), REDIS_URL: "redis://localhost:6379" });
const prisma = new PrismaService(config);
const db = new DbContextService(prisma, config);

const asManagerA = { companyId: ids.company, userId: ids.managerA, role: "CITY_MANAGER" as const, cityIds: [ids.cityA] };
const asSub = { companyId: ids.company, userId: ids.sub, role: "SUBCONTRACTOR" as const, cityIds: [ids.cityA] };
const asAdmin = { ...asManagerA, role: "ADMIN" as const, cityIds: [] };
const lead = (id: string, cityId: string) => ({
  id, companyId: ids.company, cityId, serviceId: ids.service, name: "Fixture Lead", phone: "+63 900 000 0000", channel: "DIRECT" as const,
});

async function cleanup() {
  // Owner role bypasses RLS (tables are not FORCEd). audit_logs is append-only even for the owner, so fixture
  // audit rows are only ever written in transactions that roll back.
  await owner.lead.deleteMany({ where: { companyId: { in: [ids.company, ids.otherCompany] } } });
  await owner.userCity.deleteMany({ where: { companyId: ids.company } });
  await owner.user.deleteMany({ where: { companyId: ids.company } });
  await owner.service.deleteMany({ where: { companyId: ids.company } });
  await owner.city.deleteMany({ where: { companyId: ids.company } });
  await owner.company.deleteMany({ where: { id: { in: [ids.company, ids.otherCompany] } } });
}

beforeAll(async () => {
  await cleanup();
  await owner.company.createMany({ data: [{ id: ids.company, name: "Fixture Co", slug: "rls-fixture-co" }, { id: ids.otherCompany, name: "Other Fixture Co", slug: "rls-other-fixture-co" }] });
  await owner.city.createMany({
    data: [
      { id: ids.cityA, companyId: ids.company, name: "Fixture A", slug: "fixture-a", serviceAreaCodes: [] },
      { id: ids.cityB, companyId: ids.company, name: "Fixture B", slug: "fixture-b", serviceAreaCodes: [] },
    ],
  });
  await owner.service.create({ data: { id: ids.service, companyId: ids.company, name: "Fixture clean", slug: "fixture-clean" } });
  await owner.user.createMany({
    data: [
      { id: ids.managerA, companyId: ids.company, email: "manager-a@fixture.test", name: "Manager A", passwordHash: "x", role: "CITY_MANAGER" },
      { id: ids.sub, companyId: ids.company, email: "sub@fixture.test", name: "Sub", passwordHash: "x", role: "SUBCONTRACTOR" },
    ],
  });
  await owner.userCity.create({ data: { userId: ids.managerA, cityId: ids.cityA, companyId: ids.company } });
  await owner.lead.createMany({ data: [lead(ids.leadA, ids.cityA), lead(ids.leadB, ids.cityB)] });
});

afterAll(async () => {
  await cleanup();
  await owner.$disconnect();
  await prisma.$disconnect();
});

describe("RLS through DbContextService", () => {
  it("readiness probe can assume the app role", async () => {
    expect(await db.ping()).toBe(true);
  });

  it("city manager A reads only city A leads", async () => {
    const rows = await db.run(asManagerA, (tx) => tx.lead.findMany({ where: { companyId: ids.company }, select: { id: true } }));
    expect(rows.map((r) => r.id)).toEqual([ids.leadA]);
  });

  it("city manager A cannot read city B's lead even by id", async () => {
    expect(await db.run(asManagerA, (tx) => tx.lead.findUnique({ where: { id: ids.leadB } }))).toBeNull();
  });

  it("admin reads both cities of their company", async () => {
    const n = await db.run(asAdmin, (tx) => tx.lead.count({ where: { companyId: ids.company } }));
    expect(n).toBe(2);
  });

  it("another company's admin sees nothing", async () => {
    const n = await db.run({ ...asAdmin, companyId: ids.otherCompany }, (tx) => tx.lead.count());
    expect(n).toBe(0);
  });

  it("subcontractor sees no leads", async () => {
    expect(await db.run(asSub, (tx) => tx.lead.count())).toBe(0);
  });

  it("city manager A cannot insert into city B (403)", async () => {
    const err = await db
      .run(asManagerA, (tx) => tx.lead.create({ data: lead("0e000000-0000-4000-8000-0000000000e9", ids.cityB) }))
      .catch((e: unknown) => e);
    expect(mapDatabaseError(err)).toMatchObject({ status: 403 });
  });

  it("maps the lead owner/SLA CHECK (23514) to 422", async () => {
    const err = await db
      .run(asAdmin, (tx) => tx.lead.update({ where: { id: ids.leadA }, data: { status: "ASSIGNED" } }))
      .catch((e: unknown) => e);
    expect(mapDatabaseError(err)).toMatchObject({ status: 422, code: "leads_owner_and_due" });
  });

  it("maps the attribution trigger (23514) to 409", async () => {
    const err = await db
      .run(asAdmin, (tx) => tx.lead.update({ where: { id: ids.leadA }, data: { channel: "GOOGLE_ADS" } }))
      .catch((e: unknown) => e);
    expect(mapDatabaseError(err)).toMatchObject({ status: 409, code: "lead_attribution_immutable" });
  });

  it("writes audit rows in the same transaction: a rollback removes both", async () => {
    const audit = new AuditService(db);
    const failure = await db
      .run(asManagerA, async (tx) => {
        await audit.record({ action: "UPDATE", entity: "lead", entityId: ids.leadA, cityId: ids.cityA });
        expect(await tx.auditLog.count({ where: { entityId: ids.leadA } })).toBe(1);
        throw new Error("rollback");
      })
      .catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(Error);
    expect(await owner.auditLog.count({ where: { entityId: ids.leadA } })).toBe(0);
  });

  it("session variables do not leak to the next transaction on the same pool", async () => {
    await db.run(asAdmin, (tx) => tx.lead.count());
    const settings = await prisma.$queryRaw<Array<{ company: string | null; role: string | null }>>`
      SELECT current_setting('app.company_id', true) AS company, current_setting('app.role', true) AS role`;
    expect(settings[0]?.company ?? "").toBe("");
    expect(settings[0]?.role ?? "").toBe("");
  });
});

/** SEC-13: Postgres itself bounds every request transaction. */
describe("transaction timeouts", () => {
  it("sets statement_timeout and idle_in_transaction_session_timeout transaction-locally", async () => {
    const rows = await db.run(asManagerA, (tx) =>
      tx.$queryRaw<Array<{ st: string; idle: string }>>`SELECT current_setting('statement_timeout') AS st,
        current_setting('idle_in_transaction_session_timeout') AS idle`,
    );
    expect(rows[0]).toEqual({ st: "10s", idle: "10s" });
    const after = await owner.$queryRaw<Array<{ st: string }>>`SELECT current_setting('statement_timeout') AS st`;
    expect(after[0]!.st).not.toBe("10s");
  });
});

/** SEC-10: the per-request re-check reads the caller's own row through RLS, for every login role. */
describe("DbPrincipalValidator under RLS", () => {
  const validator = new DbPrincipalValidator(db);
  const principalA = { userId: ids.managerA, companyId: ids.company, role: "CITY_MANAGER" as const, cityIds: [ids.cityA] };
  const principalSub = { userId: ids.sub, companyId: ids.company, role: "SUBCONTRACTOR" as const, cityIds: [] };
  const now = new Date();

  it("accepts a current token (manager and subcontractor can read their own row)", async () => {
    expect(await db.run(asManagerA, () => validator.staleReason(principalA, now))).toBeNull();
    expect(await db.run({ ...asSub, cityIds: [] }, () => validator.staleReason(principalSub, now))).toBeNull();
  });

  it("refuses after a city is removed, a demotion or a deactivation", async () => {
    await owner.userCity.deleteMany({ where: { userId: ids.managerA } });
    expect(await db.run(asManagerA, () => validator.staleReason(principalA, now))).toBe("city_removed");
    await owner.userCity.create({ data: { userId: ids.managerA, cityId: ids.cityA, companyId: ids.company } });

    await owner.user.update({ where: { id: ids.managerA }, data: { role: "STAFF" } });
    expect(await db.run(asManagerA, () => validator.staleReason(principalA, now))).toBe("role_changed");
    await owner.user.update({ where: { id: ids.managerA }, data: { role: "CITY_MANAGER", active: false } });
    expect(await db.run(asManagerA, () => validator.staleReason(principalA, now))).toBe("user_inactive");
    await owner.user.update({ where: { id: ids.managerA }, data: { active: true } });
  });

  it("a token naming another company's user finds nothing", async () => {
    const forged = { ...principalA, companyId: ids.otherCompany };
    expect(await db.run({ ...asManagerA, companyId: ids.otherCompany }, () => validator.staleReason(forged, now))).toBe("user_missing");
  });
});
