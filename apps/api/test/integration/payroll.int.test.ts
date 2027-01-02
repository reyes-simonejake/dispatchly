/**
 * Phase 4c commission and staff pay through the real HTTP app, migrations and RLS (docs/PAYROLL.md §9). Jobs are finished, invoiced and paid
 * the normal way; only their dates are moved back by the owner, because a statement can be approved only after its period has ended.
 */
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { commissionDueMinor, CommissionRule, commissionForJobMinor, JobPayout, MyPayStatement, paged, PayRunDetail, PayRunSummary, PayStatementDetail, payPeriodFor, splitCommission } from "@dispatchly/shared";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { QUEUE_PORT } from "../../src/queue/queue.port.js";
import { bootApp } from "./app.js";
import { FakeQueue } from "./fake-queue.js";
import { cleanup, emailOf, F, id, ownerClient, PASSWORD, seedFixtures } from "./support.js";

const owner = ownerClient();
let app: INestApplication;
let close: () => Promise<void>;
const tokens: Record<string, string> = {};
const http = () => request(app.getHttpServer());
const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
const get = (who: string, url: string) => http().get(url).set(as(who));
const post = (who: string, url: string, body: object = {}, key?: string) => http().post(url).set({ ...as(who), ...(key ? { "Idempotency-Key": key } : {}) }).send(body);
const put = (who: string, url: string, body: object) => http().put(url).set(as(who)).send(body);
const del = (who: string, url: string) => http().delete(url).set(as(who));

const DAY = 86_400_000;
const today = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10); // Asia/Manila
const current = payPeriodFor(today);
const back = (start: string) => payPeriodFor(new Date(Date.parse(start) - DAY).toISOString().slice(0, 10));
const last = back(current.periodStart);
const older = back(last.periodStart);

const coManager = id("ab", 20);
const customer = id("ca", 1), address = id("aa", 1), customerB = id("ca", 2), addressB = id("aa", 2);
const STAFF_BPS = 1_000, MANAGER_FLAT = 5_001;
const audits = (entity: string, entityId: string) => owner.auditLog.count({ where: { companyId: F.company, entity, entityId } });

let n = 0;
/** A job finished on a day of `period`, by this crew (the first one leads). Two hours apart, so nobody clashes even with travel time. */
async function finished(period: { periodStart: string }, crew: string[], city = F.cityA): Promise<string> {
  const start = new Date(Date.parse(period.periodStart) + DAY + n++ * 7_200_000);
  const at = city === F.cityA ? { customerId: customer, addressId: address } : { customerId: customerB, addressId: addressB };
  const job = await owner.job.create({ data: { companyId: F.company, cityId: city, serviceId: F.svcRegular, ...at, scheduledStart: start, scheduledEnd: new Date(start.getTime() + 3_000_000) } });
  for (const [i, userId] of crew.entries()) await owner.jobAssignment.create({ data: { companyId: F.company, cityId: city, jobId: job.id, userId, isLead: i === 0, slotStart: start, slotEnd: new Date(start.getTime() + 3_000_000) } });
  await owner.job.update({ where: { id: job.id }, data: { status: "IN_PROGRESS", startedAt: start } });
  await owner.job.update({ where: { id: job.id }, data: { status: "DONE", completedAt: new Date(start.getTime() + 3_000_000) } });
  return job.id;
}

/** Invoiced and paid through the API. The history row of PAID is then moved into `period` (triggers off: it is append-only). */
async function paid(jobId: string, unitPriceMinor: number, period: { periodStart: string }): Promise<{ paymentId: string; baseMinor: number; totalMinor: number }> {
  const inv = await post("admin", "/invoices", { jobId, lines: [{ description: "Regular clean", unitPriceMinor, qty: 1 }] }).expect(201);
  const sent = await post("admin", `/invoices/${inv.body.id}/send`).expect(200);
  const pay = await post("admin", `/invoices/${inv.body.id}/payments`, { method: "CASH", amountMinor: sent.body.totalMinor, receivedAt: new Date().toISOString() }, randomUUID()).expect(201);
  await owner.$transaction([
    owner.$executeRaw`SET LOCAL session_replication_role = replica`,
    owner.$executeRaw`UPDATE "job_status_events" SET "at" = ${new Date(Date.parse(period.periodStart) + 3 * DAY)} WHERE "jobId" = ${jobId}::uuid AND "toStatus" = 'PAID'`,
  ]);
  return { paymentId: pay.body.id, baseMinor: sent.body.subtotalMinor - sent.body.discountMinor, totalMinor: sent.body.totalMinor };
}

const build = (who: string, periodStart: string, cityId = F.cityA) => post(who, "/pay-runs", { cityId, periodStart });
const statementOf = (run: PayRunDetail, userId: string) => run.statements.find((s) => s.userId === userId)!;

beforeAll(async () => {
  await seedFixtures(owner);
  await owner.user.create({ data: { id: coManager, companyId: F.company, email: "cora.manager@fixture.test", name: "Cora Manager", passwordHash: "x", role: "CITY_MANAGER" } });
  await owner.userCity.create({ data: { userId: coManager, cityId: F.cityA, companyId: F.company } });
  await owner.customer.createMany({
    data: [
      { id: customer, companyId: F.company, cityId: F.cityA, name: "Teresa Villanueva", phone: "0917 333 0001" },
      { id: customerB, companyId: F.company, cityId: F.cityB, name: "Bea Bautista", phone: "0917 333 0003" },
    ],
  });
  await owner.address.createMany({
    data: [
      { id: address, companyId: F.company, cityId: F.cityA, customerId: customer, line1: "12 Mabini St", postcode: "6000" },
      { id: addressB, companyId: F.company, cityId: F.cityB, customerId: customerB, line1: "1 Bonifacio St", postcode: "7000" },
    ],
  });
  ({ app, close } = await bootApp((b) => b.overrideProvider(QUEUE_PORT).useValue(new FakeQueue()), { TRUST_PROXY: "0" }));
  for (const [who, name] of [["admin", "Ana Admin"], ["mgrA", "Mia Manager A"], ["mgrB", "Max Manager B"], ["staff1", "Sam Staff One"], ["staff2", "Sol Staff Two"], ["sub", "Subi Crew"]] as const) {
    const r = await http().post("/auth/login").send({ email: emailOf(name), password: PASSWORD, companySlug: F.slug }).expect(200);
    tokens[who] = r.body.accessToken;
  }
  // in force long before the test jobs: only the owner can write a rule in the past
  const effectiveFrom = new Date(Date.parse(older.periodStart) - 60 * DAY);
  await owner.commissionRule.createMany({
    data: [
      { companyId: F.company, role: "STAFF", kind: "PERCENT", rateBps: STAFF_BPS, effectiveFrom },
      { companyId: F.company, role: "CITY_MANAGER", kind: "FLAT", flatMinor: MANAGER_FLAT, effectiveFrom },
    ],
  });
});
afterAll(async () => {
  await close?.();
  await cleanup(owner);
  await owner.$disconnect();
});

describe("commission rules", () => {
  const soon = () => new Date(Date.now() + 5 * DAY).toISOString();
  const rule = (over: object = {}) => ({ serviceId: F.svcDeep, role: "STAFF", kind: "PERCENT", rateBps: 500, effectiveFrom: soon(), ...over });

  it("an ADMIN adds each kind, everyone managing can read them, and the database writes the one audit row", async () => {
    const tiers = [{ fromMinor: 0, toMinor: 100_000, rateBps: 100 }, { fromMinor: 100_000, toMinor: null, rateBps: 300 }];
    const a = await post("admin", "/commission-rules", rule({ effectiveFrom: new Date().toISOString() })).expect(201);
    expect(CommissionRule.parse(a.body)).toMatchObject({ kind: "PERCENT", rateBps: 500, tiers: null, flatMinor: null, used: false, effectiveTo: null });
    const b = await post("admin", "/commission-rules", { serviceId: F.svcDeep, role: "CITY_MANAGER", kind: "TIERED", tiers, effectiveFrom: soon() }).expect(201);
    expect(CommissionRule.parse(b.body).tiers).toEqual(tiers);
    await post("admin", "/commission-rules", { serviceId: F.svcDeep, role: null, kind: "FLAT", flatMinor: 100, effectiveFrom: soon() }).expect(201);
    expect(await audits("commission_rule", a.body.id)).toBe(1);
    expect(z.array(CommissionRule).parse((await get("mgrA", "/commission-rules").expect(200)).body)).toHaveLength(5);
  });

  it("refuses an overlap, a past start, an unknown service, bad tiers and a role that earns no commission", async () => {
    expect((await post("admin", "/commission-rules", rule()).expect(409)).body.code).toBe("commission_rule_overlap");
    expect((await post("admin", "/commission-rules", rule({ serviceId: F.svcRegular, effectiveFrom: new Date(Date.now() - DAY).toISOString() })).expect(422)).body.code).toBe("commission_rule_backdated");
    await post("admin", "/commission-rules", rule({ serviceId: randomUUID() })).expect(422);
    await post("admin", "/commission-rules", rule({ role: "SUBCONTRACTOR" })).expect(400);
    await post("admin", "/commission-rules", { serviceId: null, role: null, kind: "TIERED", tiers: [{ fromMinor: 5, toMinor: null, rateBps: 1 }], effectiveFrom: soon() }).expect(400);
  });

  it("ends a rule once: not in the past, not before it starts, not twice", async () => {
    const rules = z.array(CommissionRule).parse((await get("admin", "/commission-rules")).body);
    const live = rules.find((r) => r.serviceId === F.svcDeep && r.role === "STAFF")!;
    const future = rules.find((r) => r.serviceId === F.svcDeep && r.role === "CITY_MANAGER")!;
    const end = (ruleId: string, at: number) => post("admin", `/commission-rules/${ruleId}/end`, { effectiveTo: new Date(at).toISOString() });
    expect((await end(live.id, Date.now() - DAY).expect(422)).body.code).toBe("commission_rule_backdated");
    expect((await end(future.id, Date.now() + DAY).expect(422)).body.code).toBe("invalid_range");
    // "Now" is the database's now: a moment inside the 5 minutes of slack is moved up to it. Sending Date.now() instead left the rule
    // ending a little in the future, and the second end below answering 200, whenever the database clock was behind this one.
    const sent = Date.now() - 60_000;
    const ended = (await end(live.id, sent).expect(200)).body.effectiveTo as string;
    expect(Date.parse(ended), "moved up to the database's now, never left in the past").toBeGreaterThan(sent + 30_000);
    expect((await end(live.id, Date.now() + DAY).expect(409)).body.code).toBe("commission_rule_locked");
    await end(randomUUID(), Date.now() + DAY).expect(404);
  });

  it("only an ADMIN writes; crew cannot even read", async () => {
    await post("mgrA", "/commission-rules", rule()).expect(403);
    await post("mgrA", `/commission-rules/${randomUUID()}/end`, { effectiveTo: soon() }).expect(403);
    for (const who of ["staff1", "sub"]) await get(who, "/commission-rules").expect(403);
  });
});

describe("a pay run from job to payslip", () => {
  let jobId: string, subJob: string, run: PayRunDetail, base: number;
  let payment: Awaited<ReturnType<typeof paid>>;
  const staff = () => statementOf(run, F.staffA1).id;
  const share = (userId: string) => splitCommission(commissionForJobMinor({ kind: "PERCENT", rateBps: STAFF_BPS }, base), [{ userId: F.staffA1, isLead: true }, { userId: F.staffA2, isLead: false }]).find((s) => s.userId === userId)!.amountMinor;
  const reload = async (id: string) => PayStatementDetail.parse((await get("admin", `/pay-statements/${id}`).expect(200)).body);

  it("builds the draft: the paid job's commission, split to the centavo, linked to the job", async () => {
    jobId = await finished(last, [F.staffA1, F.staffA2]);
    payment = await paid(jobId, 333_335, last);
    base = payment.baseMinor;
    subJob = await finished(last, [F.sub]);
    const first = await build("mgrA", last.periodStart).expect(201);
    run = PayRunDetail.parse(first.body);
    expect(run).toMatchObject({ status: "DRAFT", ...last, statementCount: run.statements.length });
    expect(statementOf(run, F.staffA1)).toMatchObject({ netMinor: share(F.staffA1), jobCount: 1, canAct: true, number: null });
    expect(statementOf(run, F.staffA2).netMinor).toBe(share(F.staffA2));
    expect(share(F.staffA1) + share(F.staffA2)).toBe(commissionForJobMinor({ kind: "PERCENT", rateBps: STAFF_BPS }, base));
    expect(statementOf(run, F.mgrA).netMinor + statementOf(run, coManager).netMinor).toBe(MANAGER_FLAT);

    const detail = await reload(staff());
    const job = await owner.job.findUniqueOrThrow({ where: { id: jobId } });
    expect(detail.lines).toHaveLength(1);
    expect(detail.lines[0]).toMatchObject({ kind: "COMMISSION", jobId, jobReference: job.reference, serviceName: "Regular clean", basis: { baseMinor: base, sharedBy: 2, shareMinor: share(F.staffA1) } });
  });

  it("building again changes nothing and answers 200; the list shows the run with its total", async () => {
    const again = PayRunDetail.parse((await build("admin", last.periodStart).expect(200)).body);
    expect(again.statements.map((s) => [s.userId, s.netMinor])).toEqual(run.statements.map((s) => [s.userId, s.netMinor]));
    expect(await audits("pay_run", run.id)).toBe(2);
    const list = paged(PayRunSummary).parse((await get("mgrA", `/pay-runs?cityId=${F.cityA}&status=DRAFT`).expect(200)).body);
    expect(list).toMatchObject({ total: 1, items: [{ id: run.id, statementCount: run.statementCount, payoutMinor: run.payoutMinor }] });
  });

  it("another city's manager and the crew are kept out of everything", async () => {
    await get("mgrB", `/pay-runs/${run.id}`).expect(404);
    await get("mgrB", `/pay-statements/${staff()}`).expect(404);
    await post("mgrB", `/pay-statements/${staff()}/approve`, { expectedNetMinor: share(F.staffA1) }).expect(404);
    await post("mgrB", `/pay-statements/${staff()}/mark-paid`).expect(404);
    await post("mgrB", `/pay-statements/${staff()}/adjustments`, { amountMinor: 1, reason: "Not my city" }, randomUUID()).expect(404);
    await get("mgrB", `/jobs/${subJob}/payouts`).expect(404);
    await put("mgrB", `/jobs/${subJob}/assignments/${F.sub}/payout`, { payoutMinor: 1 }).expect(404);
    await build("mgrB", last.periodStart).expect(403);
    await get("mgrB", `/pay-runs?cityId=${F.cityA}`).expect(403);
    expect((await get("mgrB", "/pay-runs").expect(200)).body).toEqual({ items: [], total: 0 });
    for (const who of ["staff1", "sub"]) {
      for (const url of ["/pay-runs", `/pay-runs/${run.id}`, `/pay-statements/${staff()}`, `/jobs/${subJob}/payouts`]) await get(who, url).expect(403);
      await build(who, last.periodStart).expect(403);
      await post(who, `/pay-statements/${staff()}/approve`, { expectedNetMinor: share(F.staffA1) }).expect(403);
      await put(who, `/jobs/${subJob}/assignments/${F.sub}/payout`, { payoutMinor: 1 }).expect(403);
    }
    await get("admin", `/pay-runs/${randomUUID()}`).expect(404);
    await get("admin", `/pay-statements/${randomUUID()}`).expect(404);
  });

  it("a manager acts on neither their own pay nor a fellow manager's, and sees no sum behind their own", async () => {
    const own = statementOf(run, F.mgrA), other = statementOf(run, coManager);
    const seen = PayRunDetail.parse((await get("mgrA", `/pay-runs/${run.id}`)).body);
    expect([statementOf(seen, F.mgrA).canAct, statementOf(seen, coManager).canAct]).toEqual([false, false]);
    expect((await get("mgrA", `/pay-statements/${own.id}`).expect(200)).body.lines[0].basis).toBeNull();
    for (const [s, code] of [[own, "pay_statement_own"], [other, "forbidden"]] as const) {
      expect((await post("mgrA", `/pay-statements/${s.id}/approve`, { expectedNetMinor: s.netMinor }).expect(403)).body.code).toBe(code);
      expect((await post("mgrA", `/pay-statements/${s.id}/adjustments`, { amountMinor: 100, reason: "A little extra" }, randomUUID()).expect(403)).body.code).toBe(code);
      expect((await post("mgrA", `/pay-statements/${s.id}/mark-paid`).expect(403)).body.code).toBe(code);
    }
    expect(PayStatementDetail.parse((await post("admin", `/pay-statements/${own.id}/approve`, { expectedNetMinor: own.netMinor }).expect(200)).body).status).toBe("APPROVED");
  });

  it("a subcontractor's missing amount warns and blocks, until a manager sets it; then it locks", async () => {
    const sid = statementOf(run, F.sub).id;
    expect(run.warnings).toContainEqual(expect.objectContaining({ kind: "PAYOUT_AMOUNT_MISSING", jobId: subJob, userId: F.sub }));
    expect(z.array(JobPayout).parse((await get("mgrA", `/jobs/${subJob}/payouts`).expect(200)).body)).toEqual([{ userId: F.sub, userName: "Subi Crew", payoutMinor: null, locked: false }]);
    expect((await post("mgrA", `/pay-statements/${sid}/approve`, { expectedNetMinor: 0 }).expect(409)).body.code).toBe("payout_amount_missing");
    await put("mgrA", `/jobs/${subJob}/assignments/${F.sub}/payout`, { payoutMinor: -1 }).expect(400);
    await put("mgrA", `/jobs/${jobId}/assignments/${F.staffA1}/payout`, { payoutMinor: 100 }).expect(404); // STAFF never have one
    const set = await put("mgrA", `/jobs/${subJob}/assignments/${F.sub}/payout`, { payoutMinor: 80_000 }).expect(200);
    expect(JobPayout.parse(set.body)).toEqual({ userId: F.sub, userName: "Subi Crew", payoutMinor: 80_000, locked: false });
    expect(await reload(sid)).toMatchObject({ netMinor: 80_000, missingAmountCount: 0 }); // the draft followed at once
    await post("mgrA", `/pay-statements/${sid}/approve`, { expectedNetMinor: 80_000 }).expect(200);
    expect((await put("mgrA", `/jobs/${subJob}/assignments/${F.sub}/payout`, { payoutMinor: 90_000 }).expect(409)).body.code).toBe("payout_locked");
    expect((await get("mgrA", `/jobs/${subJob}/payouts`)).body[0].locked).toBe(true);
  });

  it("an adjustment is added once per key, can be taken off, and a computed line cannot", async () => {
    const url = `/pay-statements/${staff()}/adjustments`, key = randomUUID(), body = { amountMinor: 2_500, reason: "Taxi home after a late job" };
    await post("mgrA", url, body).expect(428);
    await post("mgrA", url, { ...body, amountMinor: 0 }, randomUUID()).expect(400);
    const added = PayStatementDetail.parse((await post("mgrA", url, body, key).expect(201)).body);
    expect(added.netMinor).toBe(share(F.staffA1) + 2_500);
    const line = added.lines.find((l) => l.kind === "ADJUSTMENT")!;
    expect(line).toMatchObject({ reason: body.reason, createdByName: "Mia Manager A", jobId: null });
    expect((await post("mgrA", url, body, key).expect(201)).body.netMinor).toBe(added.netMinor);
    expect((await post("mgrA", url, { ...body, amountMinor: 9 }, key).expect(422)).body.code).toBe("idempotency_key_reused");
    expect(await audits("pay_line", line.id)).toBe(1);
    await del("mgrA", `/pay-statements/${statementOf(run, F.staffA2).id}/adjustments/${line.id}`).expect(404); // not on that statement
    await del("mgrB", `${url}/${line.id}`).expect(404);
    const computed = added.lines.find((l) => l.kind === "COMMISSION")!;
    expect((await del("mgrA", `${url}/${computed.id}`).expect(409)).body.code).toBe("pay_statement_invalid_transition");
    expect(PayStatementDetail.parse((await del("mgrA", `${url}/${line.id}`).expect(200)).body).netMinor).toBe(share(F.staffA1));
  });

  it("a partial refund after the draft: approval of the old total is refused, and the refreshed draft is already there", async () => {
    const before = share(F.staffA1);
    await post("admin", `/payments/${payment.paymentId}/refunds`, { amountMinor: 100_001, reason: "One room was missed" }, randomUUID()).expect(201);
    const calculated = (await owner.payRun.findUniqueOrThrow({ where: { id: run.id } })).calculatedAt;
    const r = await post("mgrA", `/pay-statements/${staff()}/approve`, { expectedNetMinor: before }).expect(409);
    expect(r.body).toMatchObject({ code: "pay_run_changed" });
    const now = await reload(staff());
    expect(now).toMatchObject({ status: "DRAFT", netMinor: commissionDueMinor(before, { totalMinor: payment.totalMinor, paidMinor: payment.totalMinor - 100_001 }) });
    expect(now.netMinor).toBeLessThan(before);
    expect((await owner.payRun.findUniqueOrThrow({ where: { id: run.id } })).calculatedAt.getTime()).toBeGreaterThan(calculated.getTime());
  });

  it("two approvals at the same moment: one wins, and it is numbered, frozen and audited once", async () => {
    const { netMinor } = await reload(staff());
    const both = await Promise.all([post("mgrA", `/pay-statements/${staff()}/approve`, { expectedNetMinor: netMinor }), post("admin", `/pay-statements/${staff()}/approve`, { expectedNetMinor: netMinor })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(both.find((r) => r.status === 409)!.body.code).toBe("pay_statement_invalid_transition");
    expect(await reload(staff())).toMatchObject({ status: "APPROVED", number: expect.stringMatching(/^PS-\d{6,}$/), approvedByName: expect.any(String) });
    expect(await audits("pay_statement", staff())).toBe(1);
    expect((await post("mgrA", `/pay-statements/${staff()}/adjustments`, { amountMinor: 1, reason: "Too late now" }, randomUUID()).expect(409)).body.code).toBe("pay_statement_invalid_transition");
  });

  it("only one draft per city: another period is refused with the id of the open one", async () => {
    const r = await build("mgrA", older.periodStart).expect(409);
    expect(r.body).toMatchObject({ code: "pay_run_draft_exists", payRunId: run.id });
  });

  it("My pay: own approved statements only, with no rate, base or price, for every role that earns", async () => {
    const mine = z.array(MyPayStatement).parse((await get("staff1", "/me/pay-statements").expect(200)).body);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ id: staff(), status: "APPROVED", cityName: "Fixture A", ...last });
    expect(JSON.stringify(mine)).not.toMatch(/basis|rate|base|shared|jobId|userId/i);
    expect((await get("staff2", "/me/pay-statements").expect(200)).body).toEqual([]); // still a draft
    expect((await get("sub", "/me/pay-statements").expect(200)).body).toHaveLength(1);
    expect((await get("mgrA", "/me/pay-statements").expect(200)).body).toHaveLength(1);
    expect((await get("staff1", "/me/pay-statements?page=2&pageSize=1").expect(200)).body).toEqual([]);
    await get("admin", "/me/pay-statements").expect(403);
    await http().get("/me/pay-statements").expect(401);
  });

  it("marks paid once, and the run is paid when every statement is", async () => {
    expect((await post("mgrA", `/pay-statements/${statementOf(run, F.staffA2).id}/mark-paid`).expect(409)).body.code).toBe("pay_statement_invalid_transition");
    for (const s of PayRunDetail.parse((await get("admin", `/pay-runs/${run.id}`)).body).statements) {
      if (s.status === "DRAFT") await post("admin", `/pay-statements/${s.id}/approve`, { expectedNetMinor: s.netMinor }).expect(200);
      expect((await post("admin", `/pay-statements/${s.id}/mark-paid`).expect(200)).body).toMatchObject({ status: "PAID", paidAt: expect.any(String) });
    }
    expect((await post("admin", `/pay-statements/${staff()}/mark-paid`).expect(409)).body.code).toBe("pay_statement_invalid_transition");
    expect((await get("admin", `/pay-runs/${run.id}`)).body.status).toBe("PAID");
    expect((await build("admin", last.periodStart).expect(409)).body.code).toBe("pay_statement_invalid_transition");
  });

  it("the rest of the money goes back: the next run deducts exactly what was paid, but cannot be approved before its period ends", async () => {
    const paidOut = (await reload(staff())).netMinor;
    await post("admin", `/payments/${payment.paymentId}/refunds`, { amountMinor: payment.totalMinor - 100_001, reason: "The rest went back too" }, randomUUID()).expect(201);
    const next = PayRunDetail.parse((await build("mgrA", current.periodStart).expect(201)).body);
    const s = statementOf(next, F.staffA1);
    expect(s).toMatchObject({ netMinor: -paidOut, payoutMinor: 0 });
    expect((await reload(s.id)).lines).toEqual([expect.objectContaining({ kind: "REFUND_DEDUCTION", jobId, amountMinor: -paidOut })]);
    expect((await post("mgrA", `/pay-statements/${s.id}/approve`, { expectedNetMinor: s.netMinor }).expect(422)).body.code).toBe("pay_period_invalid");
    const future = payPeriodFor(new Date(Date.parse(current.periodEnd) + DAY).toISOString().slice(0, 10));
    expect((await build("mgrA", future.periodStart, F.cityA).expect(422)).body.code).toBe("pay_period_invalid");
    await build("mgrA", today.slice(0, 8) + "02").expect(400);
  });
});

it("amounts go by the role a person had when the job was done, not the one they have now", async () => {
  const jobId = await finished(last, [F.sub, F.staffA1]);
  const url = (userId: string) => `/jobs/${jobId}/assignments/${userId}/payout`;
  const listed = async () => z.array(JobPayout).parse((await get("mgrA", `/jobs/${jobId}/payouts`).expect(200)).body).map((p) => [p.userId, p.payoutMinor]);
  const role = (userId: string, r: "STAFF" | "SUBCONTRACTOR" | "CITY_MANAGER") => owner.user.update({ where: { id: userId }, data: { role: r } });
  try {
    await role(F.sub, "STAFF"); // SEC-77: still listed, still settable
    await role(F.staffA1, "SUBCONTRACTOR"); // and this one still is not
    expect(await listed()).toEqual([[F.sub, null]]);
    await put("mgrA", url(F.sub), { payoutMinor: 70_000 }).expect(200);
    await put("mgrA", url(F.staffA1), { payoutMinor: 70_000 }).expect(404);
    await role(F.sub, "CITY_MANAGER"); // SEC-78: now only an ADMIN sets it
    await put("mgrA", url(F.sub), { payoutMinor: 71_000 }).expect(404);
    await put("admin", url(F.sub), { payoutMinor: 72_000 }).expect(200);
    expect(await listed()).toEqual([[F.sub, 72_000]]);
  } finally {
    await role(F.sub, "SUBCONTRACTOR");
    await role(F.staffA1, "STAFF");
  }
});

it("a person who has left the city keeps a readable statement: RLS hides their user row from the manager", async () => {
  const jobId = await finished(last, [F.staffA3], F.cityB);
  await paid(jobId, 200_000, last);
  const run = PayRunDetail.parse((await build("mgrB", last.periodStart, F.cityB).expect(201)).body);
  const s = statementOf(run, F.staffA3); // Sky works in city A only
  expect(s.userName).toBe("Former team member");
  expect(PayStatementDetail.parse((await get("mgrB", `/pay-statements/${s.id}`).expect(200)).body).lines).toHaveLength(1);
});

it("one key at the same moment on two cities' statements: one is added, the other is told the key was reused (SEC-81)", async () => {
  const ids = await Promise.all(([[F.cityA, F.staffA2], [F.cityB, F.staffA3]] as const).map(async ([cityId, userId]) => {
    const s = await owner.payStatement.findFirst({ where: { cityId, userId, status: "DRAFT" } });
    return s!.id;
  }));
  for (let round = 0; round < 4; round++) {
    const key = randomUUID();
    const both = await Promise.all(ids.map((s) => post("admin", `/pay-statements/${s}/adjustments`, { amountMinor: 100, reason: "Same key twice" }, key)));
    expect(both.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(both.find((r) => r.status === 422)!.body.code).toBe("idempotency_key_reused");
  }
});

it("My pay names the city of each payslip, and still opens one from a city the person has left", async () => {
  const s = await owner.payStatement.findFirstOrThrow({ where: { cityId: F.cityB, userId: F.staffA3, status: "DRAFT" } });
  await post("admin", `/pay-statements/${s.id}/approve`, { expectedNetMinor: s.netMinor }).expect(200);
  const r = await http().post("/auth/login").send({ email: emailOf("Sky Staff Three"), password: PASSWORD, companySlug: F.slug }).expect(200);
  tokens.staff3 = r.body.accessToken;
  const mine = z.array(MyPayStatement).parse((await get("staff3", "/me/pay-statements").expect(200)).body);
  expect(mine).toEqual([expect.objectContaining({ id: s.id, cityName: null })]); // Sky works in city A only
});
