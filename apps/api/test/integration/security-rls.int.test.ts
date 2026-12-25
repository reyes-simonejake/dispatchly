/**
 * Security regression tests for the database findings of the Phase 0 review (SEC-01 to SEC-05, SEC-07).
 * Every query goes through the real DbContextService (SET LOCAL ROLE dispatchly_app + app.* settings), so these are the
 * rules the API actually runs under, not the owner's view. Needs DATABASE_URL at a MIGRATED database (see rls.int.test.ts).
 *
 * Each describe names the finding it guards. `prisma/verify.ts` (db role) probes the same rules from SQL; these tests
 * prove them through the API's own database layer and keep them in the API test run.
 *
 * Fixtures: their own company ("sec-fixture-co") plus a second company for cross-tenant references, removed afterwards.
 * audit_logs is append-only even for the owner, so audit rows are only written inside transactions that roll back.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mapDatabaseError } from "../../src/common/db-errors.js";
import { loadConfig } from "../../src/config/env.js";
import { DbContextService, type Tx } from "../../src/db/db-context.service.js";
import { PrismaService } from "../../src/db/prisma.service.js";
import { systemContext } from "../../src/db/session-context.js";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("test:integration needs DATABASE_URL (see handoffs/2026-12-07-backend-to-qa.md)");

const id = (n: string) => `5ec00000-0000-4000-8000-${n.padStart(12, "0")}`;
const ids = {
  co: id("1"), other: id("2"),
  cityA: id("a1"), cityB: id("b1"), otherCity: id("c1"),
  svc: id("51"), otherSvc: id("52"),
  admin: id("d01"), mgrA: id("d02"), mgrB: id("d03"), staffA: id("d04"), staffB: id("d05"), sub: id("d06"), otherUser: id("d07"),
  custA: id("e01"), custB: id("e02"), otherCust: id("e03"),
  adrA: id("f01"), adrB: id("f02"), otherAdr: id("f03"),
  jobA: id("a01"), jobB: id("a02"),
  invA: id("a11"), invB: id("a12"), lineA: id("a21"), payA: id("a31"),
  chkA: id("a41"),
  lead: id("a51"),
};
const SECRET_HASH = "fixture-hash-" + randomBytes(8).toString("hex");

const owner = new PrismaClient({ datasources: { db: { url } } });
const config = loadConfig({ NODE_ENV: "test", DATABASE_URL: url, JWT_ACCESS_SECRET: randomBytes(24).toString("hex"), JWT_REFRESH_SECRET: randomBytes(24).toString("hex"), REDIS_URL: "redis://localhost:6379" });
const prisma = new PrismaService(config);
const db = new DbContextService(prisma, config);

type Role = "ADMIN" | "CITY_MANAGER" | "STAFF" | "SUBCONTRACTOR";
const ctx = (userId: string, role: Role, cityIds: string[]) => ({ companyId: ids.co, userId, role, cityIds });
const admin = ctx(ids.admin, "ADMIN", []);
const mgrA = ctx(ids.mgrA, "CITY_MANAGER", [ids.cityA]);
const mgrB = ctx(ids.mgrB, "CITY_MANAGER", [ids.cityB]);
const staffA = ctx(ids.staffA, "STAFF", [ids.cityA]);
const sub = ctx(ids.sub, "SUBCONTRACTOR", [ids.cityA]);

/** HTTP status the API would answer for a failed database call, or "ok" when it succeeded. */
async function outcome(work: Promise<unknown>): Promise<number | "ok" | "unmapped"> {
  try {
    await work;
    return "ok";
  } catch (e) {
    return mapDatabaseError(e)?.status ?? "unmapped";
  }
}

const SENTINEL = new Error("rollback-sentinel");
/** Runs work and always rolls back, returning what work returned (for writes that must leave no trace, e.g. audit rows). */
async function rolledBack<T>(context: Parameters<DbContextService["run"]>[0], work: (tx: Tx) => Promise<T>): Promise<T> {
  let out!: T;
  await db
    .run(context, async (tx) => {
      out = await work(tx);
      throw SENTINEL;
    })
    .catch((e: unknown) => {
      if (e !== SENTINEL) throw e;
    });
  return out;
}

async function cleanup() {
  const cos = { in: [ids.co, ids.other] };
  await owner.refreshToken.deleteMany({ where: { companyId: cos } });
  // Invoices, lines and payments are legal records: even the owner needs the explicit opt-in to delete them (test database only).
  await owner.$transaction([
    owner.$executeRaw`SET LOCAL dispatchly.allow_legal_delete = 'on'`,
    owner.payment.deleteMany({ where: { companyId: cos } }),
    owner.invoiceLine.deleteMany({ where: { companyId: cos } }),
    owner.invoice.deleteMany({ where: { companyId: cos } }),
  ]);
  await owner.checklistItem.deleteMany({ where: { companyId: cos } });
  await owner.jobAssignment.deleteMany({ where: { companyId: cos } });
  await owner.job.deleteMany({ where: { companyId: cos } });
  await owner.lead.deleteMany({ where: { companyId: cos } }); // cascades lead_routing_decisions
  await owner.address.deleteMany({ where: { companyId: cos } });
  await owner.customer.deleteMany({ where: { companyId: cos } });
  await owner.userCity.deleteMany({ where: { companyId: cos } });
  await owner.user.deleteMany({ where: { companyId: cos } });
  await owner.service.deleteMany({ where: { companyId: cos } });
  await owner.city.deleteMany({ where: { companyId: cos } });
  // Creating jobs and invoices allocates per-company reference counters (RESTRICT FK to companies).
  await owner.$executeRaw`DELETE FROM company_counters WHERE "companyId" IN (${ids.co}::uuid, ${ids.other}::uuid)`;
  await owner.company.deleteMany({ where: { id: cos } });
}

const user = (uid: string, companyId: string, role: Role, name: string, rateMinor: number | null) => ({
  id: uid, companyId, email: `${name.toLowerCase().replace(/\W+/g, "-")}@sec-fixture.test`, name, role, rateMinor,
  passwordHash: SECRET_HASH, totpSecretEnc: `enc:${name}`,
});
const jobData = (jid: string, cityId: string, customerId: string, addressId: string) => ({
  id: jid, companyId: ids.co, cityId, serviceId: ids.svc, customerId, addressId,
  scheduledStart: new Date("2026-12-08T01:00:00Z"), scheduledEnd: new Date("2026-12-08T03:00:00Z"),
});

beforeAll(async () => {
  await cleanup();
  await owner.company.createMany({
    data: [{ id: ids.co, name: "Sec Fixture Co", slug: "sec-fixture-co" }, { id: ids.other, name: "Sec Other Co", slug: "sec-other-co" }],
  });
  await owner.city.createMany({
    data: [
      { id: ids.cityA, companyId: ids.co, name: "Sec A", slug: "sec-a", serviceAreaCodes: [] },
      { id: ids.cityB, companyId: ids.co, name: "Sec B", slug: "sec-b", serviceAreaCodes: [] },
      { id: ids.otherCity, companyId: ids.other, name: "Sec Other", slug: "sec-other", serviceAreaCodes: [] },
    ],
  });
  await owner.service.createMany({
    data: [
      { id: ids.svc, companyId: ids.co, name: "Sec clean", slug: "sec-clean" },
      { id: ids.otherSvc, companyId: ids.other, name: "Other clean", slug: "other-clean" },
    ],
  });
  await owner.user.createMany({
    data: [
      user(ids.admin, ids.co, "ADMIN", "Sec Admin", null),
      user(ids.mgrA, ids.co, "CITY_MANAGER", "Sec Manager A", 4000),
      user(ids.mgrB, ids.co, "CITY_MANAGER", "Sec Manager B", 4100),
      user(ids.staffA, ids.co, "STAFF", "Sec Staff A", 1500),
      user(ids.staffB, ids.co, "STAFF", "Sec Staff B", 1700),
      user(ids.sub, ids.co, "SUBCONTRACTOR", "Sec Sub", 2500),
      user(ids.otherUser, ids.other, "STAFF", "Other Staff", 1000),
    ],
  });
  await owner.userCity.createMany({
    data: [
      { userId: ids.mgrA, cityId: ids.cityA, companyId: ids.co },
      { userId: ids.mgrB, cityId: ids.cityB, companyId: ids.co },
      { userId: ids.staffA, cityId: ids.cityA, companyId: ids.co },
      { userId: ids.staffB, cityId: ids.cityB, companyId: ids.co },
      { userId: ids.sub, cityId: ids.cityA, companyId: ids.co },
      { userId: ids.otherUser, cityId: ids.otherCity, companyId: ids.other },
    ],
  });
  // One live customer per phone in a company (dedupe rule): every fixture customer gets its own number.
  let phoneSeq = 0;
  const cust = (cid: string, companyId: string, cityId: string, n: string) => {
    const tail = String(++phoneSeq).padStart(4, "0");
    return { id: cid, companyId, cityId, name: n, phone: `+63 900 000 ${tail}`, phoneNorm: `+63900000${tail}` };
  };
  await owner.customer.createMany({
    data: [cust(ids.custA, ids.co, ids.cityA, "Cust A"), cust(ids.custB, ids.co, ids.cityB, "Cust B"), cust(ids.otherCust, ids.other, ids.otherCity, "Cust Other")],
  });
  await owner.address.createMany({
    data: [
      { id: ids.adrA, companyId: ids.co, cityId: ids.cityA, customerId: ids.custA, line1: "1 A Street", postcode: "A1" },
      { id: ids.adrB, companyId: ids.co, cityId: ids.cityB, customerId: ids.custB, line1: "9 B Street", postcode: "B1" },
      { id: ids.otherAdr, companyId: ids.other, cityId: ids.otherCity, customerId: ids.otherCust, line1: "5 Other Street", postcode: "O1" },
    ],
  });
  await owner.job.createMany({ data: [jobData(ids.jobA, ids.cityA, ids.custA, ids.adrA), jobData(ids.jobB, ids.cityB, ids.custB, ids.adrB)] });
  await owner.jobAssignment.createMany({
    data: [
      { companyId: ids.co, cityId: ids.cityA, jobId: ids.jobA, userId: ids.sub, payoutMinor: 90_000 },
      { companyId: ids.co, cityId: ids.cityA, jobId: ids.jobA, userId: ids.staffA, payoutMinor: 50_000 },
    ],
  });
  await owner.checklistItem.create({ data: { id: ids.chkA, companyId: ids.co, cityId: ids.cityA, jobId: ids.jobA, label: "Clean oven" } });
  // One transaction: the database proves at COMMIT that subtotal = sum of lines and paidMinor = sum of payments.
  await owner.$transaction([
    owner.invoice.createMany({
      data: [
        { id: ids.invA, companyId: ids.co, cityId: ids.cityA, customerId: ids.custA, jobId: ids.jobA, subtotalMinor: 89_286, taxMinor: 10_714, totalMinor: 100_000, paidMinor: 100_000 },
        { id: ids.invB, companyId: ids.co, cityId: ids.cityB, customerId: ids.custB, jobId: ids.jobB, subtotalMinor: 0, totalMinor: 0 },
      ],
    }),
    owner.invoiceLine.create({
      data: { id: ids.lineA, companyId: ids.co, cityId: ids.cityA, invoiceId: ids.invA, description: "Deep clean", quantity: 1, unitPriceMinor: 89_286, lineTotalMinor: 89_286 },
    }),
    owner.payment.create({
      data: { id: ids.payA, companyId: ids.co, cityId: ids.cityA, invoiceId: ids.invA, amountMinor: 100_000, status: "SUCCEEDED", paidAt: new Date() },
    }),
  ]);
  await owner.lead.create({
    data: { id: ids.lead, companyId: ids.co, cityId: ids.cityA, serviceId: ids.svc, name: "Sec Lead", phone: "+63 900 000 0002", channel: "DIRECT" },
  });
  await owner.leadRoutingDecision.create({ data: { companyId: ids.co, cityId: ids.cityA, leadId: ids.lead, rule: "city+service" } });
});

afterAll(async () => {
  await cleanup();
  await owner.$disconnect();
  await prisma.$disconnect();
});

describe("SEC-01: money tables and payouts are closed to field roles", () => {
  it.each([["STAFF", staffA], ["SUBCONTRACTOR", sub]] as const)("%s reads no invoices, invoice lines or payments", async (_n, who) => {
    const [inv, lines, pay] = await db.run(who, (tx) => Promise.all([tx.invoice.count(), tx.invoiceLine.count(), tx.payment.count()]));
    expect([inv, lines, pay]).toEqual([0, 0, 0]);
  });

  it("STAFF cannot insert an invoice, an invoice line or a payment", async () => {
    const base = { companyId: ids.co, cityId: ids.cityA };
    const inv = await outcome(db.run(staffA, (tx) => tx.invoice.create({ data: { ...base, customerId: ids.custA, subtotalMinor: 0, totalMinor: 0 } })));
    const line = await outcome(db.run(staffA, (tx) => tx.invoiceLine.create({ data: { ...base, invoiceId: ids.invA, description: "x", unitPriceMinor: 1, lineTotalMinor: 1 } })));
    const pay = await outcome(db.run(staffA, (tx) => tx.payment.create({ data: { ...base, invoiceId: ids.invA, amountMinor: 1, status: "SUCCEEDED", method: "CASH", createdById: ids.staffA } })));
    expect([inv, line, pay]).toEqual([403, 403, 403]);
  });

  it("STAFF cannot rewrite an invoice total (the row is invisible: no rows change)", async () => {
    const r = await db.run(staffA, (tx) => tx.invoice.updateMany({ where: { id: ids.invA }, data: { subtotalMinor: 1, totalMinor: 1 } }));
    expect(r.count).toBe(0);
    expect((await owner.invoice.findUniqueOrThrow({ where: { id: ids.invA } })).totalMinor).toBe(100_000);
  });

  it("STAFF cannot mark a job PAID even though a SUCCEEDED payment exists", async () => {
    const status = await outcome(db.run(staffA, (tx) => tx.job.update({ where: { id: ids.jobA }, data: { status: "PAID" } })));
    expect(status).toBe(403);
    expect((await owner.job.findUniqueOrThrow({ where: { id: ids.jobA } })).status).toBe("SCHEDULED");
  });

  it("CITY_MANAGER reads payments and writes invoices in their city, but cannot record a payment", async () => {
    expect(await db.run(mgrA, (tx) => tx.payment.count())).toBe(1);
    const upd = await db.run(mgrA, (tx) => tx.invoice.updateMany({ where: { id: ids.invA }, data: { discountMinor: 0 } }));
    expect(upd.count).toBe(1);
    const pay = await outcome(
      db.run(mgrA, (tx) => tx.payment.create({ data: { companyId: ids.co, cityId: ids.cityA, invoiceId: ids.invA, amountMinor: 1, status: "SUCCEEDED", method: "CASH", createdById: ids.mgrA } })),
    );
    expect(pay).toBe(403);
  });

  it("a manager of another city sees none of city A's money", async () => {
    const [inv, pay] = await db.run(mgrB, (tx) => Promise.all([tx.invoice.findMany({ select: { id: true } }), tx.payment.count()]));
    expect(inv.map((i) => i.id)).toEqual([ids.invB]);
    expect(pay).toBe(0);
  });

  it("ADMIN can record a payment (the webhook path); the legit route still works", async () => {
    const made = await rolledBack(admin, (tx) =>
      tx.payment.create({ data: { companyId: ids.co, cityId: ids.cityA, invoiceId: ids.invA, amountMinor: 1, status: "PENDING", method: "CASH", createdById: ids.admin }, select: { id: true } }),
    );
    expect(made.id).toBeTruthy();
  });

  it("STAFF sees only their own job_assignments row, never another crew's payout", async () => {
    const rows = await db.run(staffA, (tx) => tx.jobAssignment.findMany({ select: { userId: true, payoutMinor: true } }));
    expect(rows).toEqual([{ userId: ids.staffA, payoutMinor: 50_000 }]);
  });

  it("SUBCONTRACTOR sees only their own payout", async () => {
    const rows = await db.run(sub, (tx) => tx.jobAssignment.findMany({ select: { userId: true, payoutMinor: true } }));
    expect(rows).toEqual([{ userId: ids.sub, payoutMinor: 90_000 }]);
  });

  it("CITY_MANAGER still sees every payout in their city and none in another", async () => {
    const a = await db.run(mgrA, (tx) => tx.jobAssignment.count());
    const b = await db.run(mgrB, (tx) => tx.jobAssignment.count());
    expect([a, b]).toEqual([2, 0]);
  });

  it("field roles only see jobs they are assigned to", async () => {
    expect((await db.run(staffA, (tx) => tx.job.findMany({ select: { id: true } }))).map((j) => j.id)).toEqual([ids.jobA]);
    expect((await db.run(sub, (tx) => tx.job.findMany({ select: { id: true } }))).map((j) => j.id)).toEqual([ids.jobA]);
  });
});

describe("SEC-02: credentials, pay rates and the staff directory", () => {
  const roles = [["ADMIN", admin], ["CITY_MANAGER", mgrA], ["STAFF", staffA], ["SUBCONTRACTOR", sub]] as const;

  it.each(roles)("%s cannot select passwordHash, totpSecretEnc or rateMinor (permission denied, mapped to 403)", async (_n, who) => {
    for (const col of ["passwordHash", "totpSecretEnc", "rateMinor"] as const) {
      const status = await outcome(db.run(who, (tx) => tx.user.findMany({ select: { id: true, [col]: true } })));
      expect(status, `select ${col}`).toBe(403);
    }
  });

  it("SELECT * on users is refused too (a lazy query cannot leak the hash)", async () => {
    const status = await outcome(db.run(staffA, (tx) => tx.$queryRawUnsafe(`SELECT * FROM users`)));
    expect(status).toBe(403);
  });

  it("filtering on a secret column is refused (no blind hash probing with WHERE)", async () => {
    const status = await outcome(db.run(staffA, (tx) => tx.$queryRawUnsafe(`SELECT id FROM users WHERE "passwordHash" LIKE 'fixture%'`)));
    expect(status).toBe(403);
  });

  it("nobody can UPDATE the secret columns directly, not even ADMIN", async () => {
    const hash = await outcome(db.run(admin, (tx) => tx.user.update({ where: { id: ids.staffA }, data: { passwordHash: "x" } })));
    const rate = await outcome(db.run(admin, (tx) => tx.user.update({ where: { id: ids.staffA }, data: { rateMinor: 1 } })));
    expect([hash, rate]).toEqual([403, 403]);
    const row = await owner.user.findUniqueOrThrow({ where: { id: ids.staffA } });
    expect([row.passwordHash, row.rateMinor]).toEqual([SECRET_HASH, 1500]);
  });

  it("the rate is readable only through app_user_rates(): admin all, manager their city, staff self", async () => {
    const rates = (who: typeof admin) =>
      db.run(who, (tx) => tx.$queryRawUnsafe<Array<{ id: string; rateMinor: number | null }>>(`SELECT id, "rateMinor" FROM app_user_rates()`));
    const ofAdmin = new Set((await rates(admin)).map((r) => r.id));
    expect(ofAdmin).toEqual(new Set([ids.admin, ids.mgrA, ids.mgrB, ids.staffA, ids.staffB, ids.sub]));
    const ofMgr = (await rates(mgrA)).map((r) => r.id).sort();
    expect(ofMgr).toEqual([ids.mgrA, ids.staffA, ids.sub].sort());
    expect(await rates(staffA)).toEqual([{ id: ids.staffA, rateMinor: 1500 }]);
    expect(await rates(sub)).toEqual([{ id: ids.sub, rateMinor: 2500 }]);
  });

  it("only an ADMIN can set a pay rate, and only inside their company", async () => {
    const asStaff = await outcome(db.run(staffA, (tx) => tx.$executeRawUnsafe(`SELECT app_set_user_rate('${ids.staffA}'::uuid, 99999)`)));
    const asMgr = await outcome(db.run(mgrA, (tx) => tx.$executeRawUnsafe(`SELECT app_set_user_rate('${ids.staffA}'::uuid, 99999)`)));
    expect([asStaff, asMgr]).toEqual([403, 403]);
    const crossTenant = await outcome(db.run(admin, (tx) => tx.$executeRawUnsafe(`SELECT app_set_user_rate('${ids.otherUser}'::uuid, 1)`)));
    expect(crossTenant).not.toBe("ok");
    expect((await owner.user.findUniqueOrThrow({ where: { id: ids.otherUser } })).rateMinor).toBe(1000);
  });

  it("a manager sees only users who share one of their cities", async () => {
    const seen = (await db.run(mgrA, (tx) => tx.user.findMany({ select: { id: true } }))).map((u) => u.id).sort();
    expect(seen).toEqual([ids.mgrA, ids.staffA, ids.sub].sort());
    const seenB = (await db.run(mgrB, (tx) => tx.user.findMany({ select: { id: true } }))).map((u) => u.id).sort();
    expect(seenB).toEqual([ids.mgrB, ids.staffB].sort());
  });

  it("a manager cannot list another city's staff by id or via user_cities", async () => {
    expect(await db.run(mgrA, (tx) => tx.user.findUnique({ where: { id: ids.staffB }, select: { id: true } }))).toBeNull();
    const cities = await db.run(mgrA, (tx) => tx.userCity.findMany({ where: { cityId: ids.cityB } }));
    expect(cities).toEqual([]);
  });

  it("a subcontractor sees only themselves", async () => {
    const seen = await db.run(sub, (tx) => tx.user.findMany({ select: { id: true } }));
    expect(seen.map((u) => u.id)).toEqual([ids.sub]);
  });

  it("the admin sees the whole company and nobody from another company", async () => {
    const seen = new Set((await db.run(admin, (tx) => tx.user.findMany({ select: { id: true } }))).map((u) => u.id));
    expect(seen.has(ids.otherUser)).toBe(false);
    expect(seen.size).toBe(6);
  });

  it("app_login_lookup still returns the credentials the login route needs, without a session", async () => {
    const rows = await prisma.$queryRawUnsafe<Array<{ id: string; passwordHash: string }>>(
      `SELECT id, "passwordHash" FROM app_login_lookup('${ids.co}'::uuid, 'sec-staff-a@sec-fixture.test')`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.passwordHash).toBe(SECRET_HASH);
  });
});

describe("SEC-03: a field role may only change progress fields on a job", () => {
  const touch = (who: typeof sub, data: Record<string, unknown>) => outcome(db.run(who, (tx) => tx.job.update({ where: { id: ids.jobA }, data })));

  it.each([
    ["addressId", { addressId: ids.adrB }],
    ["customerId", { customerId: ids.custB }],
    ["cityId", { cityId: ids.cityB }],
    ["scheduledStart", { scheduledStart: new Date("2026-12-20T01:00:00Z") }],
    ["deletedAt", { deletedAt: new Date() }],
  ])("a subcontractor changing %s is rejected", async (_f, data) => {
    expect(await touch(sub, data)).toBe(403);
    const job = await owner.job.findUniqueOrThrow({ where: { id: ids.jobA } });
    expect([job.addressId, job.customerId, job.cityId, job.deletedAt]).toEqual([ids.adrA, ids.custA, ids.cityA, null]);
  });

  it("STAFF is held to the same list", async () => {
    expect(await touch(staffA, { addressId: ids.adrB })).toBe(403);
  });

  it("status, startedAt, completedAt-adjacent fields and notes still work (rolled back)", async () => {
    const out = await rolledBack(sub, (tx) =>
      tx.job.update({ where: { id: ids.jobA }, data: { status: "IN_PROGRESS", startedAt: new Date("2026-12-08T01:05:00Z"), notes: "Arrived" }, select: { status: true, notes: true } }),
    );
    expect(out).toEqual({ status: "IN_PROGRESS", notes: "Arrived" });
  });

  it("a field role cannot skip states: SCHEDULED straight to CANCELLED or PAID is rejected", async () => {
    expect(await touch(sub, { status: "CANCELLED" })).toBe(403);
    expect(await touch(sub, { status: "PAID" })).toBe(403);
  });

  it("a field role cannot create or delete jobs", async () => {
    const ins = await outcome(db.run(sub, (tx) => tx.job.create({ data: jobData(randomUUID(), ids.cityA, ids.custA, ids.adrA) })));
    const del = await db.run(sub, (tx) => tx.job.deleteMany({ where: { id: ids.jobA } }));
    expect(ins).toBe(403);
    expect(del.count).toBe(0);
  });

  it("a field role cannot touch a job they are not assigned to", async () => {
    const r = await db.run(sub, (tx) => tx.job.updateMany({ where: { id: ids.jobB }, data: { notes: "nope" } }));
    expect(r.count).toBe(0);
  });
});

describe("SEC-04: checklists cannot be emptied to bypass 'DONE needs a complete checklist'", () => {
  it("a subcontractor cannot DELETE or INSERT checklist items", async () => {
    const del = await db.run(sub, (tx) => tx.checklistItem.deleteMany({ where: { jobId: ids.jobA } }));
    expect(del.count).toBe(0);
    expect(await owner.checklistItem.count({ where: { jobId: ids.jobA } })).toBe(1);
    const ins = await outcome(db.run(sub, (tx) => tx.checklistItem.create({ data: { companyId: ids.co, cityId: ids.cityA, jobId: ids.jobA, label: "extra" } })));
    expect(ins).toBe(403);
  });

  it("STAFF cannot DELETE checklist items either", async () => {
    const del = await db.run(staffA, (tx) => tx.checklistItem.deleteMany({ where: { jobId: ids.jobA } }));
    expect(del.count).toBe(0);
  });

  it("DONE is rejected (409 job_checklist_incomplete) while an item is open, even after the job started", async () => {
    const err = await db
      .run(sub, async (tx) => {
        await tx.job.update({ where: { id: ids.jobA }, data: { status: "IN_PROGRESS" } });
        await tx.job.update({ where: { id: ids.jobA }, data: { status: "DONE" } });
      })
      .catch((e: unknown) => e);
    expect(mapDatabaseError(err)).toMatchObject({ status: 409, code: "job_checklist_incomplete" });
  });

  it("DONE works once the item is ticked (rolled back)", async () => {
    const out = await rolledBack(sub, async (tx) => {
      await tx.job.update({ where: { id: ids.jobA }, data: { status: "IN_PROGRESS" } });
      await tx.checklistItem.update({ where: { id: ids.chkA }, data: { done: true, doneAt: new Date(), doneById: ids.sub } });
      return tx.job.update({ where: { id: ids.jobA }, data: { status: "DONE" }, select: { status: true } });
    });
    expect(out.status).toBe("DONE");
  });

  it("a crew member cannot rename an item or move it to another job", async () => {
    const rename = await outcome(db.run(sub, (tx) => tx.checklistItem.update({ where: { id: ids.chkA }, data: { label: "renamed" } })));
    const move = await outcome(db.run(sub, (tx) => tx.checklistItem.update({ where: { id: ids.chkA }, data: { jobId: ids.jobB, cityId: ids.cityB } })));
    expect(rename).not.toBe("ok");
    expect(move).not.toBe("ok");
    expect((await owner.checklistItem.findUniqueOrThrow({ where: { id: ids.chkA } })).label).toBe("Clean oven");
  });
});

describe("SEC-05: foreign keys cannot cross a company or a city", () => {
  const fk = (p: Promise<unknown>) => outcome(p);

  it("a job cannot point at another company's customer, address or service", async () => {
    const results = await Promise.all([
      fk(db.run(admin, (tx) => tx.job.create({ data: jobData(randomUUID(), ids.cityA, ids.otherCust, ids.adrA) }))),
      fk(db.run(admin, (tx) => tx.job.create({ data: jobData(randomUUID(), ids.cityA, ids.custA, ids.otherAdr) }))),
      fk(db.run(admin, (tx) => tx.job.create({ data: { ...jobData(randomUUID(), ids.cityA, ids.custA, ids.adrA), serviceId: ids.otherSvc } }))),
    ]);
    expect(results).toEqual([422, 422, 422]);
  });

  it("a job cannot use an address that belongs to a different city of the same company", async () => {
    expect(await fk(db.run(admin, (tx) => tx.job.create({ data: jobData(randomUUID(), ids.cityA, ids.custA, ids.adrB) })))).toBe(422);
  });

  it("an invoice cannot reference another company's customer or a job in another city", async () => {
    const base = { companyId: ids.co, subtotalMinor: 0, totalMinor: 0 };
    const results = await Promise.all([
      fk(owner.invoice.create({ data: { ...base, cityId: ids.cityA, customerId: ids.otherCust } })),
      fk(owner.invoice.create({ data: { ...base, cityId: ids.cityA, customerId: ids.custA, jobId: ids.jobB } })),
    ]);
    expect(results.every((r) => r !== "ok")).toBe(true);
    expect(await owner.invoice.count({ where: { customerId: ids.otherCust } })).toBe(0);
  });

  it("a payment cannot attach to an invoice of another city", async () => {
    const r = await fk(owner.payment.create({ data: { companyId: ids.co, cityId: ids.cityA, invoiceId: ids.invB, amountMinor: 1 } }));
    expect(r).not.toBe("ok");
  });

  it("a refresh token cannot be issued for a user of another company", async () => {
    const r = await fk(
      owner.refreshToken.create({
        data: { companyId: ids.co, userId: ids.otherUser, familyId: randomUUID(), tokenHash: randomBytes(16).toString("hex"), expiresAt: new Date("2027-01-01T00:00:00Z") },
      }),
    );
    expect(r).not.toBe("ok");
  });

  it("a job assignment cannot attach another company's user", async () => {
    const r = await fk(owner.jobAssignment.create({ data: { companyId: ids.co, cityId: ids.cityA, jobId: ids.jobA, userId: ids.otherUser } }));
    expect(r).not.toBe("ok");
  });

  it("the failure is a 422 'referenced record does not exist', identical for a real foreign id and a made-up one (no existence oracle)", async () => {
    const real = await db.run(admin, (tx) => tx.job.create({ data: jobData(randomUUID(), ids.cityA, ids.otherCust, ids.adrA) })).catch((e: unknown) => mapDatabaseError(e));
    const fake = await db.run(admin, (tx) => tx.job.create({ data: jobData(randomUUID(), ids.cityA, randomUUID(), ids.adrA) })).catch((e: unknown) => mapDatabaseError(e));
    expect(real).toEqual(fake);
  });
});

describe("SEC-07: the audit trail cannot be forged and routing decisions cannot be erased", () => {
  // Raw INSERT without RETURNING on purpose: Prisma's create() adds RETURNING, and a row the caller cannot SELECT makes
  // RETURNING fail with a policy error even when the INSERT policy would have let a forged row through (probe P8 vs P8b).
  const insertAudit = (tx: Tx, actorId: string | null) =>
    tx.$executeRaw`INSERT INTO audit_logs (id, "companyId", "cityId", "actorId", action, entity, "entityId")
      VALUES (gen_random_uuid(), ${ids.co}::uuid, ${ids.cityA}::uuid, ${actorId}::uuid, 'UPDATE', 'lead', ${ids.lead})`;

  it("a caller cannot write an audit row as someone else (STAFF as ADMIN, MANAGER as STAFF)", async () => {
    const asAdmin = await outcome(db.run(staffA, (tx) => insertAudit(tx, ids.admin)));
    const asStaff = await outcome(db.run(mgrA, (tx) => insertAudit(tx, ids.staffA)));
    expect([asAdmin, asStaff]).toEqual([403, 403]);
    expect(await owner.auditLog.count({ where: { entityId: ids.lead, companyId: ids.co } })).toBe(0);
  });

  it("a caller cannot write an audit row with no actor either (only SYSTEM may)", async () => {
    expect(await outcome(db.run(staffA, (tx) => insertAudit(tx, null)))).toBe(403);
  });

  it("an honest audit row (actor = caller) is accepted (rolled back)", async () => {
    expect(await rolledBack(staffA, (tx) => insertAudit(tx, ids.staffA))).toBe(1);
  });

  it("SYSTEM may write an audit row with no actor (rolled back)", async () => {
    expect(await rolledBack(systemContext(ids.co), (tx) => insertAudit(tx, null))).toBe(1);
  });

  it("audit rows cannot be edited or deleted by the app role", async () => {
    const upd = await outcome(db.run(admin, (tx) => tx.auditLog.updateMany({ data: { reason: "tamper" } })));
    const del = await outcome(db.run(admin, (tx) => tx.auditLog.deleteMany({})));
    expect([upd, del]).toEqual([403, 403]);
  });

  it.each([["STAFF", staffA], ["CITY_MANAGER", mgrA], ["ADMIN", admin]] as const)("%s cannot DELETE lead_routing_decisions", async (_n, who) => {
    const status = await outcome(db.run(who, (tx) => tx.leadRoutingDecision.deleteMany({})));
    expect(status === 403 || status === "ok").toBe(true);
    expect(await owner.leadRoutingDecision.count({ where: { leadId: ids.lead } })).toBe(1);
  });

  it("deleting the lead itself still removes its routing decisions (cascade)", async () => {
    const leadId = randomUUID();
    await owner.lead.create({ data: { id: leadId, companyId: ids.co, cityId: ids.cityA, serviceId: ids.svc, name: "Temp", phone: "+63 900 000 0003", channel: "DIRECT" } });
    await owner.leadRoutingDecision.create({ data: { companyId: ids.co, cityId: ids.cityA, leadId, rule: "city+service" } });
    await owner.lead.delete({ where: { id: leadId } });
    expect(await owner.leadRoutingDecision.count({ where: { leadId } })).toBe(0);
  });
});

describe("Phase 4a: database-owned invoice rules hold for the API login", () => {
  const base = { companyId: ids.co, cityId: ids.cityA, customerId: ids.custA, subtotalMinor: 0, totalMinor: 0 };

  it("the database assigns INV- numbers; a supplied number is refused; a rolled-back create burns none", async () => {
    const first = await rolledBack(admin, async (tx) => (await tx.invoice.create({ data: base, select: { number: true } })).number);
    const second = await rolledBack(admin, async (tx) => (await tx.invoice.create({ data: base, select: { number: true } })).number);
    expect(first).toMatch(/^INV-\d{6}$/);
    expect(second).toBe(first);
    const forged = await outcome(db.run(admin, (tx) => tx.invoice.create({ data: { ...base, number: "FORGED" } })));
    expect(forged).not.toBe("ok");
  });

  it("an invoice whose tax is not 12% of subtotal minus discount is refused, even for ADMIN", async () => {
    const bad = await outcome(db.run(admin, (tx) => tx.invoice.create({ data: { ...base, subtotalMinor: 100_000, taxMinor: 0, totalMinor: 100_000 } })));
    expect(bad).not.toBe("ok");
  });

  it("an invoice whose subtotal does not equal its lines is refused at commit", async () => {
    const bad = await outcome(db.run(admin, (tx) => tx.invoice.create({ data: { ...base, subtotalMinor: 89_286, taxMinor: 10_714, totalMinor: 100_000 } })));
    expect(bad).not.toBe("ok");
  });

  it.each([["ADMIN", admin], ["CITY_MANAGER", mgrA]] as const)("%s cannot hard-delete an invoice, a line or a payment", async (_n, who) => {
    const results = await Promise.all([
      outcome(db.run(who, (tx) => tx.payment.deleteMany({ where: { id: ids.payA } }))),
      outcome(db.run(who, (tx) => tx.invoiceLine.deleteMany({ where: { id: ids.lineA } }))),
      outcome(db.run(who, (tx) => tx.invoice.deleteMany({ where: { id: ids.invA } }))),
    ]);
    expect(results.every((r) => r !== "ok")).toBe(true);
    expect(await owner.invoice.count({ where: { id: ids.invA } })).toBe(1);
    expect(await owner.payment.count({ where: { id: ids.payA } })).toBe(1);
  });
});
