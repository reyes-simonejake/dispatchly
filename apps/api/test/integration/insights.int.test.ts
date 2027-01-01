/**
 * Phase 5 dashboards through the real HTTP app, migrations and RLS (docs/INSIGHTS.md). Every expected number below is worked out by hand from
 * the rows made in beforeAll; nothing is computed with the code under test. All of it happens in May 2026 (Manila days).
 */
import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { CampaignReport, ConversionRow, InsightOverview, MoneyReport, OperationsReport } from "@dispatchly/shared";
import type { Prisma } from "@prisma/client";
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
const get = (who: string, url: string) => http().get(`/insights/${url}`).set(as(who));
const importRows = (who: string, rows: object[]) => http().post("/insights/ad-spend/import").set(as(who)).send({ rows });

const MAY = "from=2026-05-01&to=2026-05-31";
const campA = id("e1", 1), campShared = id("e1", 2), campB = id("e1", 3), campFriends = id("e1", 4), campOther = id("e1", 5);
const customerA = id("ca", 1), addressA = id("aa", 1), customerB = id("ca", 2), addressB = id("aa", 2);
/** Manila wall-clock time as an instant. */
const at = (day: string, time = "10:00") => new Date(`${day}T${time}:00+08:00`);
const min = (d: Date, m: number) => new Date(d.getTime() + m * 60_000);

interface Work { city?: "A" | "B"; service?: string; day: string; net?: number; campaign?: string | null; channel?: "GOOGLE_ADS" | "META_ADS" | "ORGANIC"; gclid?: string; fbclid?: string; crew?: string; lateStart?: number; lead?: boolean }
let n = 0;
/** Lead (asked and answered after `reply` minutes) → accepted quote → booking → job finished on `day`. */
async function work(w: Work): Promise<string> {
  const isA = (w.city ?? "A") === "A";
  const base = { companyId: F.company, cityId: isA ? F.cityA : F.cityB };
  const who = isA ? { customerId: customerA, addressId: addressA } : { customerId: customerB, addressId: addressB };
  const serviceId = w.service ?? F.svcRegular;
  const start = at(w.day, `${String(8 + 3 * (n++ % 4)).padStart(2, "0")}:00`);
  let bookingId: string | null = null;
  if (w.lead !== false) {
    const lead = await owner.lead.create({
      data: { ...base, serviceId, customerId: who.customerId, name: "Teresa Villanueva", phone: "0917 333 0001", channel: w.channel ?? "GOOGLE_ADS", campaignId: w.campaign ?? null, gclid: w.gclid ?? null, fbclid: w.fbclid ?? null, status: "BOOKED", assigneeId: F.admin, createdAt: at("2026-04-02"), slaDueAt: at("2026-04-02", "10:15"), firstContactAt: at("2026-04-02", "10:05") },
    });
    const net = w.net ?? 0;
    const quote = await owner.quote.create({ data: { ...base, ...who, leadId: lead.id, lines: [{ priceItemId: null, description: "Clean", qty: 1, unitPriceMinor: net, totalMinor: net }], subtotalMinor: net, taxMinor: Math.round(net * 0.12), totalMinor: net + Math.round(net * 0.12), status: "ACCEPTED", sentAt: at("2026-04-03"), acceptedAt: at("2026-04-03"), acceptedByName: "Teresa Villanueva" } });
    bookingId = (await owner.booking.create({ data: { ...base, ...who, quoteId: quote.id, status: "CONFIRMED", startsAt: start, endsAt: min(start, 60) } })).id;
  }
  const job = await owner.job.create({ data: { ...base, ...who, serviceId, bookingId, scheduledStart: start, scheduledEnd: min(start, 60) } });
  if (w.crew) await owner.jobAssignment.create({ data: { ...base, jobId: job.id, userId: w.crew, isLead: true } });
  await owner.job.update({ where: { id: job.id }, data: { status: "IN_PROGRESS", startedAt: min(start, w.lateStart ?? 0) } });
  await owner.job.update({ where: { id: job.id }, data: { status: "DONE", completedAt: min(start, 60) } });
  return job.id;
}
/** Copied from the job's quote, or for `net` when it has none. Sent, and paid by this much. */
async function invoice(jobId: string, payMinor: number, net?: number): Promise<string> {
  const inv = await http().post("/invoices").set(as("admin")).send({ jobId, ...(net ? { lines: [{ description: "Clean", unitPriceMinor: net, qty: 1 }] } : {}) }).expect(201);
  await http().post(`/invoices/${inv.body.id}/send`).set(as("admin")).send({}).expect(200);
  if (payMinor) await http().post(`/invoices/${inv.body.id}/payments`).set({ ...as("admin"), "Idempotency-Key": randomUUID() }).send({ method: "CASH", amountMinor: payMinor, receivedAt: new Date().toISOString() }).expect(201);
  return inv.body.id as string;
}
const lead = (over: Partial<Prisma.LeadUncheckedCreateInput>) =>
  owner.lead.create({ data: { companyId: F.company, cityId: F.cityA, serviceId: F.svcRegular, name: "Ramon Cruz", phone: "0917 444 0001", channel: "GOOGLE_ADS", status: "CONTACTED", assigneeId: F.admin, createdAt: at("2026-05-10"), slaDueAt: at("2026-05-10", "10:15"), ...over } });
const overview = async (who: string, query = MAY) => InsightOverview.parse((await get(who, `overview?${query}`).expect(200)).body);
const campaigns = async (who: string, query = MAY) => CampaignReport.parse((await get(who, `campaigns?${query}`).expect(200)).body);

beforeAll(async () => {
  await seedFixtures(owner);
  await owner.customer.createMany({
    data: [
      { id: customerA, companyId: F.company, cityId: F.cityA, name: "Teresa Villanueva", phone: "0917 333 0001" },
      { id: customerB, companyId: F.company, cityId: F.cityB, name: "Bea Bautista", phone: "0917 333 0003" },
    ],
  });
  await owner.address.createMany({
    data: [
      { id: addressA, companyId: F.company, cityId: F.cityA, customerId: customerA, line1: "1 Fixture St", postcode: "1000" },
      { id: addressB, companyId: F.company, cityId: F.cityB, customerId: customerB, line1: "2 Fixture St", postcode: "2000" },
    ],
  });
  const camp = (cid: string, utm: string, channel: "GOOGLE_ADS" | "META_ADS" | "REFERRAL", cityId: string | null) => ({ id: cid, companyId: F.company, cityId, name: `Ad ${utm}`, channel, utmCampaign: utm, startsOn: new Date("2026-01-01") });
  await owner.campaign.createMany({
    data: [camp(campA, "fix-a", "GOOGLE_ADS", F.cityA), camp(campShared, "fix-shared", "META_ADS", null), camp(campB, "fix-b", "GOOGLE_ADS", F.cityB), camp(campFriends, "fix-friends", "REFERRAL", null), { ...camp(campOther, "fix-other", "GOOGLE_ADS", F.otherCity), companyId: F.otherCompany }],
  });
  ({ app, close } = await bootApp((b) => b.overrideProvider(QUEUE_PORT).useValue(new FakeQueue()), { TRUST_PROXY: "0" }));
  for (const [key, name] of Object.entries({ admin: "Ana Admin", mgrA: "Mia Manager A", mgrB: "Max Manager B", staff: "Sam Staff One", sub: "Subi Crew" })) {
    tokens[key] = (await http().post("/auth/login").send({ email: emailOf(name), password: PASSWORD, companySlug: F.slug }).expect(200)).body.accessToken;
  }

  // ── Finished in May. City A: 1000.00 paid, 500.00 half paid, 300.00 quoted but not invoiced, one with no price. City B: 2000.00 unpaid.
  const a1 = await work({ day: "2026-05-04", net: 100_000, campaign: campA, gclid: "click-1", crew: F.staffA1 });
  await invoice(a1, 112_000);
  const a2 = await work({ day: "2026-05-12", net: 50_000, campaign: campShared, channel: "META_ADS", fbclid: "fb-1", service: F.svcDeep, crew: F.staffA1, lateStart: 15 });
  const halfPaid = await invoice(a2, 28_000);
  await work({ day: "2026-05-13", net: 30_000, campaign: campA, crew: F.staffA1, lateStart: 16 });
  await work({ day: "2026-05-13", lead: false });
  const b1 = await work({ city: "B", day: "2026-05-20", net: 200_000, campaign: campB, gclid: "click-2" });
  const unpaid = await invoice(b1, 0);
  // Edges: 23:59 on 30 April and 00:00 on 1 June in Manila are outside May; 00:00 on 1 May and 23:59 on 31 May are inside (jobs of 1.00 each).
  for (const [day, time, inside] of [["2026-04-30", "23:59", false], ["2026-05-01", "00:00", true], ["2026-05-31", "23:59", true], ["2026-06-01", "00:00", false]] as const) {
    const j = await work({ day: "2026-04-30", net: inside ? 100 : 7_700, campaign: null, channel: "ORGANIC" });
    await owner.job.update({ where: { id: j }, data: { completedAt: at(day, time) } });
  }
  // An issued invoice's dates are frozen, so the owner moves them with triggers off.
  const due = (invoiceId: string, days: number) => owner.$executeRaw`UPDATE "invoices" SET "issuedAt" = "issuedAt" - interval '60 days', "dueAt" = now() + make_interval(days => ${days}::int) WHERE "id" = ${invoiceId}::uuid`;
  await owner.$transaction([owner.$executeRaw`SET LOCAL session_replication_role = replica`, due(halfPaid, -40), due(unpaid, 5)]);

  // ── Asked in May. City A: replies after 10, 20 and 60 minutes, one never answered. City B: one, booked.
  await lead({ campaignId: campA, firstContactAt: at("2026-05-10", "10:10"), status: "BOOKED" });
  await lead({ campaignId: campA, firstContactAt: at("2026-05-10", "10:20") });
  await lead({ campaignId: campShared, channel: "META_ADS", firstContactAt: at("2026-05-10", "11:00"), serviceId: F.svcDeep });
  await lead({ status: "ASSIGNED" });
  await lead({ cityId: F.cityB, campaignId: campB, status: "BOOKED", firstContactAt: at("2026-05-10", "10:02") });
  await lead({ deletedAt: new Date() });

  await owner.adSpend.createMany({
    data: [
      { companyId: F.company, cityId: F.cityA, campaignId: campA, day: new Date("2026-05-01"), amountMinor: 20_000, clicks: 10, impressions: 100 },
      { companyId: F.company, cityId: F.cityA, campaignId: campA, day: new Date("2026-05-31"), amountMinor: 6_000, clicks: 5, impressions: 50 },
      { companyId: F.company, cityId: F.cityA, campaignId: campA, day: new Date("2026-06-01"), amountMinor: 999_999 },
      { companyId: F.company, cityId: null, campaignId: campShared, day: new Date("2026-05-10"), amountMinor: 40_000 },
      { companyId: F.company, cityId: F.cityB, campaignId: campB, day: new Date("2026-05-10"), amountMinor: 50_000 },
    ],
  });
});
afterAll(async () => {
  await close?.();
  await cleanup(owner);
  await owner.$disconnect();
});

describe("overview", () => {
  it("adds up to the hand-made totals, at the edges of the month too", async () => {
    const r = await overview("admin");
    // 1000 + 500 + 300 + (no price) + 2000 + 1 + 1
    expect(r.current).toEqual({ revenueMinor: 380_200, collectedMinor: 125_000, jobsCompleted: 7, leads: 5, booked: 2, medianFirstResponseMinutes: 15 });
    expect(r.unpricedJobs).toBe(1);
    expect(r.previousPeriod).toEqual({ from: "2026-03-31", to: "2026-04-30" });
    // The job at 23:59 on 30 April; the nine leads behind the finished work all asked on 2 April and booked.
    expect(r.previous).toEqual({ revenueMinor: 7_700, collectedMinor: 0, jobsCompleted: 1, leads: 8, booked: 8, medianFirstResponseMinutes: 5 });
    expect(r.waiting).toEqual({ leads: 1, late: 1 });
  });

  it("cities, services and weeks each add up to the same total", async () => {
    const r = await overview("admin");
    expect(r.byCity.map((c) => [c.cityId, c.revenueMinor, c.jobsCompleted, c.leads, c.medianFirstResponseMinutes])).toEqual([[F.cityB, 200_000, 1, 1, 2], [F.cityA, 180_200, 6, 4, 20]]);
    expect(r.byService.map((s) => [s.serviceId, s.revenueMinor, s.leads])).toEqual([[F.svcRegular, 330_200, 4], [F.svcDeep, 50_000, 1]]);
    expect(r.byWeek).toEqual([
      { weekStart: "2026-04-27", revenueMinor: 100, collectedMinor: 0, jobsCompleted: 1 },
      { weekStart: "2026-05-04", revenueMinor: 100_000, collectedMinor: 100_000, jobsCompleted: 1 },
      { weekStart: "2026-05-11", revenueMinor: 80_000, collectedMinor: 25_000, jobsCompleted: 3 },
      { weekStart: "2026-05-18", revenueMinor: 200_000, collectedMinor: 0, jobsCompleted: 1 },
      { weekStart: "2026-05-25", revenueMinor: 100, collectedMinor: 0, jobsCompleted: 1 },
    ]);
  });

  it("filters by service and by city, and an empty period is zeros and nulls", async () => {
    expect((await overview("admin", `${MAY}&serviceId=${F.svcDeep}`)).current).toMatchObject({ revenueMinor: 50_000, collectedMinor: 25_000, jobsCompleted: 1, leads: 1 });
    expect((await overview("admin", `${MAY}&cityId=${F.cityB}`)).current).toMatchObject({ revenueMinor: 200_000, leads: 1 });
    const none = await overview("admin", "from=2020-01-01&to=2020-01-07");
    expect(none.current).toEqual({ revenueMinor: 0, collectedMinor: 0, jobsCompleted: 0, leads: 0, booked: 0, medianFirstResponseMinutes: null });
    expect(none.byWeek).toHaveLength(2);
    expect(none.byService).toEqual([]);
  });

  it("a voided invoice gives way to its replacement: nothing is counted twice", async () => {
    const job = await work({ day: "2026-02-10", lead: false });
    const first = await invoice(job, 0, 70_000);
    await http().post(`/invoices/${first}/void`).set(as("admin")).send({ reason: "Wrong amount typed" }).expect(200);
    const feb = async () => (await overview("admin", "from=2026-02-01&to=2026-02-28")).current;
    expect(await feb()).toMatchObject({ revenueMinor: 0, jobsCompleted: 1 });
    await invoice(job, 0, 80_000);
    expect(await feb()).toMatchObject({ revenueMinor: 80_000, jobsCompleted: 1 });
  });
});

it("a job in a manager's city counts even when its customer belongs to another city", async () => {
  const job = await work({ day: "2026-03-10", lead: false });
  await invoice(job, 0, 45_000);
  await owner.$transaction([owner.$executeRaw`SET LOCAL session_replication_role = replica`, owner.$executeRaw`UPDATE "jobs" SET "customerId" = ${customerB}::uuid WHERE "id" = ${job}::uuid`]);
  const march = "from=2026-03-01&to=2026-03-30";
  for (const who of ["admin", "mgrA"]) expect((await overview(who, march)).current).toMatchObject({ jobsCompleted: 1, revenueMinor: 45_000 });
  expect((await campaigns("mgrA", march)).rows).toEqual([expect.objectContaining({ channel: "DIRECT", revenueMinor: 45_000 })]);
});

describe("ad campaigns", () => {
  it("ties cost to money, campaign by campaign", async () => {
    const r = await campaigns("admin");
    const row = (cid: string | null, channel?: string) => r.rows.find((x) => x.campaignId === cid && (!channel || x.channel === channel));
    // Three jobs: two from its own leads, and the one without a price, whose customer this ad first brought in.
    expect(row(campA)).toEqual({ campaignId: campA, name: "Ad fix-a", channel: "GOOGLE_ADS", cityId: F.cityA, leads: 2, booked: 1, jobsCompleted: 3, revenueMinor: 130_000, spendMinor: 26_000, noSpendReason: null, impressions: 150, clicks: 15 });
    expect(row(campShared)).toMatchObject({ revenueMinor: 50_000, spendMinor: 40_000, leads: 1 });
    expect(row(campB)).toMatchObject({ revenueMinor: 200_000, spendMinor: 50_000 });
    expect(row(null, "ORGANIC")).toMatchObject({ revenueMinor: 200, spendMinor: null, noSpendReason: "NOT_AN_AD" });
    expect(row(null, "GOOGLE_ADS")).toMatchObject({ leads: 1, spendMinor: null, noSpendReason: "NO_CAMPAIGN" });
    expect(r.totals).toEqual({ spendMinor: 116_000, adRevenueMinor: 380_000, adLeads: 4, adBooked: 2 });
    expect(r.rows.reduce((t, x) => t + x.revenueMinor, 0)).toBe((await overview("admin")).current.revenueMinor);
  });

  it("does not show a cost that cannot be compared: a shared ad for one city, or any ad for one service", async () => {
    const city = await campaigns("admin", `${MAY}&cityId=${F.cityA}`);
    expect(city.rows.find((x) => x.campaignId === campShared)).toMatchObject({ spendMinor: null, clicks: null, noSpendReason: "SHARED", revenueMinor: 50_000 });
    expect(city.rows.find((x) => x.campaignId === campA)).toMatchObject({ spendMinor: 26_000 });
    const service = await campaigns("admin", `${MAY}&serviceId=${F.svcRegular}`);
    expect(service.rows.filter((x) => x.spendMinor !== null)).toEqual([]);
    expect(service.totals.spendMinor).toBe(0);
  });

  it("an ad that cost money and brought nobody is listed", async () => {
    const june = await campaigns("admin", "from=2026-06-01&to=2026-06-01");
    expect(june.rows.find((x) => x.campaignId === campA)).toMatchObject({ spendMinor: 999_999, leads: 0, revenueMinor: 0 });
  });

  it("a repeat job with no lead counts for the ad that first brought the customer", async () => {
    await owner.customer.update({ where: { id: customerB }, data: { firstTouchCampaignId: campB, firstTouchChannel: "GOOGLE_ADS", firstTouchAt: at("2026-01-01") } });
    const job = await work({ city: "B", day: "2026-01-20", lead: false });
    await invoice(job, 0, 60_000);
    const r = await campaigns("admin", "from=2026-01-01&to=2026-01-31");
    expect(r.rows).toEqual([expect.objectContaining({ campaignId: campB, revenueMinor: 60_000, leads: 0 })]);
  });
});

describe("operations and money", () => {
  it("on time has 15 minutes of grace; late replies and cancellations are counted", async () => {
    const job = await owner.job.create({ data: { companyId: F.company, cityId: F.cityA, serviceId: F.svcRegular, customerId: customerA, addressId: addressA, scheduledStart: at("2026-05-28"), scheduledEnd: at("2026-05-28", "11:00") } });
    await owner.job.update({ where: { id: job.id }, data: { status: "CANCELLED", cancelledAt: new Date(), cancelReason: "Customer asked" } });
    const r = OperationsReport.parse((await get("admin", `operations?${MAY}`).expect(200)).body);
    // Late: answered after 20 and 60 minutes against 15, and the one never answered.
    expect(r).toMatchObject({ jobsPlanned: 6, jobsCancelled: 1, jobsStarted: 5, jobsStartedOnTime: 4, leads: 5, slaBreaches: 3 });
    expect(r.byCity.map((c) => [c.cityId, c.jobsPlanned, c.slaBreaches])).toEqual([[F.cityA, 5, 3], [F.cityB, 1, 0]]);
    const sam = r.crew.find((c) => c.userId === F.staffA1)!;
    expect(sam.bookedMinutes).toBe(180);
    expect(r.crew.some((c) => c.userId === F.inactive || c.userId === F.mgrA)).toBe(false);
  });

  it("time off takes away from the hours someone has", async () => {
    const day = async () => OperationsReport.parse((await get("admin", "operations?from=2026-05-06&to=2026-05-06").expect(200)).body).crew.find((c) => c.userId === F.staffA2)!.availableMinutes;
    const before = await day();
    expect(before).toBeGreaterThan(240);
    await owner.timeOff.create({ data: { companyId: F.company, userId: F.staffA2, startsAt: at("2026-05-06", "10:00"), endsAt: at("2026-05-06", "12:00"), status: "APPROVED", decidedById: F.admin, decidedAt: new Date() } });
    expect(await day()).toBe(before - 120);
  });

  it("owed money includes VAT and is split by how late it is", async () => {
    const r = MoneyReport.parse((await get("mgrA", "money").expect(200)).body);
    const bucket = (b: string) => r.ageing.find((a) => a.bucket === b)!;
    expect(bucket("D31_60")).toEqual({ bucket: "D31_60", amountMinor: 28_000, invoices: 1 }); // 560.00 less 280.00
    expect(r.byCity.map((c) => c.cityId)).toEqual([F.cityA]);
    const all = MoneyReport.parse((await get("admin", "money").expect(200)).body);
    expect(all.byCity.find((c) => c.cityId === F.cityB)).toMatchObject({ overdueMinor: 0 });
    expect(all.ageing.reduce((t, a) => t + a.amountMinor, 0)).toBe(all.outstandingMinor);
    expect(all.byCity.reduce((t, c) => t + c.outstandingMinor, 0)).toBe(all.outstandingMinor);
  });
});

describe("who sees what", () => {
  it("a city manager gets their own city only, whatever they ask for", async () => {
    const mine = await overview("mgrA");
    expect(mine.current.revenueMinor).toBe(180_200);
    expect(mine.byCity.map((c) => c.cityId)).toEqual([F.cityA]);
    expect((await overview("mgrA", `${MAY}&cityId=${F.cityA.toUpperCase()}`)).current).toEqual(mine.current);
    for (const foreign of [F.cityB, F.otherCity, randomUUID()]) {
      const r = await overview("mgrA", `${MAY}&cityId=${foreign}`);
      expect([r.current.jobsCompleted, r.current.leads, r.waiting.leads, r.byCity, r.byService]).toEqual([0, 0, 0, [], []]);
      const ops = OperationsReport.parse((await get("mgrA", `operations?${MAY}&cityId=${foreign}`).expect(200)).body);
      expect([ops.jobsPlanned, ops.byCity, ops.crew]).toEqual([0, [], []]);
      expect((await get("mgrA", `money?cityId=${foreign}`).expect(200)).body).toMatchObject({ outstandingMinor: 0, payoutsDueMinor: 0, byCity: [] });
      expect((await campaigns("mgrA", `${MAY}&cityId=${foreign}`)).rows).toEqual([]);
    }
  });

  it("a manager never learns what a company-wide ad cost, nor another city's ad", async () => {
    const res = await get("mgrA", `campaigns?${MAY}`).expect(200);
    const r = CampaignReport.parse(res.body);
    expect(r.rows.find((x) => x.campaignId === campShared)).toMatchObject({ spendMinor: null, noSpendReason: "SHARED" });
    expect(r.totals.spendMinor).toBe(26_000);
    expect(JSON.stringify(res.body)).not.toMatch(new RegExp(`${campB}|fix-b|40000`));
  });

  it("an owner never sees another company", async () => {
    expect((await overview("admin", `${MAY}&cityId=${F.otherCity}`)).current.jobsCompleted).toBe(0);
  });

  it("crew and partners get 403 everywhere; import and export are for the owner", async () => {
    for (const who of ["staff", "sub"]) for (const url of [`overview?${MAY}`, `campaigns?${MAY}`, `operations?${MAY}`, "money", `conversions?${MAY}&platform=GOOGLE_ADS`]) await get(who, url).expect(403);
    await get("mgrA", `conversions?${MAY}&platform=GOOGLE_ADS`).expect(403);
    for (const who of ["mgrA", "staff", "sub"]) await importRows(who, [{ campaign: "fix-a", day: "2026-03-01", amountMinor: 1 }]).expect(403);
    await http().get(`/insights/overview?${MAY}`).expect(401);
  });
});

describe("ad costs import", () => {
  const spendOf = (day: string) => owner.adSpend.findMany({ where: { companyId: F.company, day: new Date(day) }, select: { amountMinor: true, cityId: true, clicks: true } });

  it("adds, and replaces instead of adding when sent again", async () => {
    const rows = [{ campaign: "fix-a", day: "2026-03-01", amountMinor: 12_345, clicks: 7 }, { campaign: "fix-shared", day: "2026-03-01", amountMinor: 500 }];
    expect((await importRows("admin", rows).expect(200)).body).toEqual({ added: 2, replaced: 0 });
    expect((await importRows("admin", [{ ...rows[0]!, amountMinor: 20_000 }, { campaign: "fix-a", day: "2026-03-02", amountMinor: 1 }]).expect(200)).body).toEqual({ added: 1, replaced: 1 });
    expect((await spendOf("2026-03-01")).sort((a, b) => a.amountMinor - b.amountMinor)).toEqual([{ amountMinor: 500, cityId: null, clicks: 0 }, { amountMinor: 20_000, cityId: F.cityA, clicks: 7 }]);
    expect(await owner.auditLog.count({ where: { companyId: F.company, entity: "ad_spend", entityId: campA } })).toBe(2);
  });

  it("refuses the whole file for one wrong row, and says which", async () => {
    const good = { campaign: "fix-a", day: "2026-03-09", amountMinor: 100 };
    const unknown = await importRows("admin", [good, { ...good, campaign: "fix-typo" }, { ...good, campaign: "fix-other" }]).expect(422);
    expect(unknown.body).toMatchObject({ code: "campaign_unknown", errors: [{ path: "rows.1.campaign" }, { path: "rows.2.campaign" }] });
    expect((await importRows("admin", [good, { ...good, campaign: "fix-friends" }]).expect(422)).body).toMatchObject({ code: "campaign_not_an_ad", errors: [{ path: "rows.1.campaign" }] });
    for (const bad of [{ ...good, amountMinor: -1 }, { ...good, amountMinor: 1.5 }, { ...good, day: "2026-02-30" }, { ...good, cityId: F.cityB }]) await importRows("admin", [bad]).expect(400);
    await importRows("admin", []).expect(400);
    expect(await spendOf("2026-03-09")).toEqual([]);
  });

  it("a full part fits the body limit, and several at once do not clash", async () => {
    const day = (i: number) => new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10);
    const rows = Array.from({ length: 150 }, (_, i) => ({ campaign: "fix-a", day: day(i), amountMinor: 2_147_483_647, impressions: 2_147_483_647, clicks: 2_147_483_647 }));
    const done = await Promise.all([rows, [...rows].reverse(), rows, [...rows].reverse()].map((r) => importRows("admin", r)));
    expect(done.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(done.reduce((t, r) => t + r.body.added, 0)).toBe(150);
    const big = await campaigns("admin", "from=2024-01-01&to=2024-12-31");
    expect(big.totals.spendMinor).toBe(150 * 2_147_483_647); // far past one 32-bit amount
  });
});

it("the export lists paid jobs with a click id, and nothing about the customer", async () => {
  const google = z.array(ConversionRow).parse((await get("admin", `conversions?${MAY}&platform=GOOGLE_ADS`).expect(200)).body);
  expect(google).toEqual([{ clickId: "click-1", convertedAt: "2026-05-04T01:00:00.000Z", valueMinor: 100_000, currency: "PHP", jobReference: expect.stringMatching(/^J/) }]); // click-2 is not paid
  expect((await get("admin", `conversions?${MAY}&platform=META_ADS`).expect(200)).body).toEqual([]); // half paid
  expect(await owner.auditLog.count({ where: { companyId: F.company, entity: "conversion_export" } })).toBe(2);
});

it("a wrong period is refused in words", async () => {
  for (const q of ["from=2026-05-02&to=2026-05-01", "from=2025-01-01&to=2026-05-01", "from=2026-05-01", "from=2026-02-30&to=2026-03-01", `${MAY}&cityId=x`]) await get("admin", `overview?${q}`).expect(400);
});
