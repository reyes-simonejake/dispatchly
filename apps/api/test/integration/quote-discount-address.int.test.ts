/**
 * Quote discount reason and service address (migration 20261216000100) through the real HTTP app, the real migrations and RLS:
 * the reason goes with the discount (422 both ways), the address must be a live saved address of the quote's own customer and city (one
 * 422 for every other case, cross-city and cross-company included), STAFF cannot choose one (SEC-39), a sent quote is frozen (409), the
 * booking defaults to the quote's address, NUL bytes are refused, and the database backstops map to the same answers.
 */
import type { INestApplication } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mapDatabaseError } from "../../src/common/db-errors.js";
import { QUEUE_PORT } from "../../src/queue/queue.port.js";
import { bootApp } from "./app.js";
import { FakeQueue } from "./fake-queue.js";
import { cleanup, emailOf, F, id, ownerClient, PASSWORD, seedFixtures } from "./support.js";

const owner: PrismaClient = ownerClient();
let app: INestApplication;
let close: () => Promise<void>;
const tokens: Record<string, string> = {};
const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
const http = () => request(app.getHttpServer());
const get = (who: string, url: string) => http().get(url).set(as(who));
const post = (who: string, url: string, body: object = {}) => http().post(url).set(as(who)).send(body);
const patch = (who: string, url: string, body: object = {}) => http().patch(url).set(as(who)).send(body);

async function signIn(who: string, name: string) {
  const r = await http().post("/auth/login").send({ email: emailOf(name), password: PASSWORD, companySlug: F.slug }).expect(200);
  tokens[who] = r.body.accessToken;
}

const P = {
  customer: id("c8", 1), // city A, the quote's customer
  neighbour: id("c8", 2), // city A, another customer
  customerB: id("c8", 3), // city B
  foreign: id("c8", 4), // other company
  home: id("a8", 1), // customer's address (access notes + contact: must never reach STAFF)
  office: id("a8", 2), // customer's second address
  gone: id("a8", 3), // customer's soft-deleted address
  neighbours: id("a8", 4),
  cityB: id("a8", 5),
  foreignAddr: id("a8", 6),
  unknown: id("a8", 99),
  lead: id("1d", 1),
  price: id("b8", 1),
};
const REASON = "Loyal customer, third clean this year";
const ACCESS_NOTES = "Gate code 4417, dog in the yard";
const START = "2027-01-11T02:00:00.000Z";

const base = (over: object = {}) => ({ cityId: F.cityA, customerId: P.customer, lines: [{ priceItemId: P.price, qty: 2 }], ...over });

async function draft(over: object = {}, who = "mgrA"): Promise<string> {
  return (await post(who, "/quotes", base(over)).expect(201)).body.id;
}
async function accepted(over: object = {}): Promise<string> {
  const q = await draft(over);
  const sent = await post("mgrA", `/quotes/${q}/send`, {}).expect(200);
  await http().post(`/public/quotes/${sent.body.publicToken}/accept`).send({ name: "Teresa Villanueva" }).expect(200);
  return q;
}

beforeAll(async () => {
  await seedFixtures(owner);
  ({ app, close } = await bootApp((b) => b.overrideProvider(QUEUE_PORT).useValue(new FakeQueue()), { TRUST_PROXY: "0" }));
  for (const [who, name] of [["admin", "Ana Admin"], ["mgrA", "Mia Manager A"], ["mgrB", "Max Manager B"], ["staff1", "Sam Staff One"], ["staff2", "Sol Staff Two"]] as const) await signIn(who, name);
  await owner.customer.createMany({
    data: [
      { id: P.customer, companyId: F.company, cityId: F.cityA, name: "Teresa Villanueva", phone: "0917 222 0001" },
      { id: P.neighbour, companyId: F.company, cityId: F.cityA, name: "Nilo Santos", phone: "0917 222 0002" },
      { id: P.customerB, companyId: F.company, cityId: F.cityB, name: "Bea Bautista", phone: "0917 222 0003" },
      { id: P.foreign, companyId: F.otherCompany, cityId: F.otherCity, name: "Olga Other", phone: "0917 222 0004" },
    ],
  });
  await owner.address.createMany({
    data: [
      { id: P.home, companyId: F.company, cityId: F.cityA, customerId: P.customer, label: "Home", line1: "12 Mabini St", postcode: "6000", contactName: "Teresa", accessNotes: ACCESS_NOTES },
      { id: P.office, companyId: F.company, cityId: F.cityA, customerId: P.customer, label: "Office", line1: "8 Rizal Ave", postcode: "6000" },
      { id: P.gone, companyId: F.company, cityId: F.cityA, customerId: P.customer, label: "Old flat", line1: "3 Luna St", postcode: "6000", deletedAt: new Date() },
      { id: P.neighbours, companyId: F.company, cityId: F.cityA, customerId: P.neighbour, line1: "14 Mabini St", postcode: "6000" },
      { id: P.cityB, companyId: F.company, cityId: F.cityB, customerId: P.customerB, line1: "1 Bonifacio St", postcode: "7000" },
      { id: P.foreignAddr, companyId: F.otherCompany, cityId: F.otherCity, customerId: P.foreign, line1: "9 Elsewhere Rd", postcode: "9000" },
    ],
  });
  await owner.lead.create({ data: { id: P.lead, companyId: F.company, cityId: F.cityA, serviceId: F.svcRegular, channel: "DIRECT", name: "Teresa Villanueva", phone: "0917 222 0001", customerId: P.customer, status: "ASSIGNED", assigneeId: F.staffA1 } });
  await owner.priceItem.create({ data: { id: P.price, companyId: F.company, serviceId: F.svcRegular, name: "Regular clean", sizeLabel: "2 bedroom", unitPriceMinor: 250_000 } });
});
afterAll(async () => {
  await close();
  await cleanup(owner);
  await owner.$disconnect();
});

describe("discount reason", () => {
  it("a manager's discount with a reason is stored, returned and audited", async () => {
    const r = await post("mgrA", "/quotes", base({ discountMinor: 50_000, discountReason: `  ${REASON}  ` })).expect(201);
    expect(r.body).toMatchObject({ discountMinor: 50_000, discountReason: REASON, addressId: null, subtotalMinor: 500_000, taxMinor: 54_000, totalMinor: 504_000 });
    expect((await owner.quote.findUnique({ where: { id: r.body.id } }))?.discountReason).toBe(REASON);
    const audit = await owner.auditLog.findFirst({ where: { entity: "quote", entityId: r.body.id, action: "CREATE", after: { path: ["discountReason"], equals: REASON } } });
    expect(audit).not.toBeNull();
  });
  it("a discount without a reason is 422 discount_reason_required; nothing is stored", async () => {
    const before = await owner.quote.count({ where: { companyId: F.company } });
    const r = await post("mgrA", "/quotes", base({ discountMinor: 50_000 })).expect(422);
    expect(r.body.code).toBe("discount_reason_required");
    expect(r.body.detail).toMatch(/why/i);
    expect(await owner.quote.count({ where: { companyId: F.company } })).toBe(before);
  });
  it("a reason without a discount is 422 discount_reason_without_discount", async () => {
    expect((await post("mgrA", "/quotes", base({ discountReason: REASON })).expect(422)).body.code).toBe("discount_reason_without_discount");
    expect((await post("mgrA", "/quotes", base({ discountMinor: 0, discountReason: REASON })).expect(422)).body.code).toBe("discount_reason_without_discount");
  });
  it("too short, blank or too long is a 400 naming the field", async () => {
    for (const reason of ["ab", "     ", "x".repeat(501)]) {
      const r = await post("mgrA", "/quotes", base({ discountMinor: 100, discountReason: reason })).expect(400);
      expect(JSON.stringify(r.body)).toContain("discountReason");
    }
    await post("mgrA", "/quotes", base({ discountMinor: 100, discountReason: "x".repeat(500) })).expect(201);
  });
  it("a NUL byte in the reason is a 400 validation_failed, not a 500, and is never stored", async () => {
    const before = await owner.quote.count({ where: { companyId: F.company } });
    const r = await post("mgrA", "/quotes", base({ discountMinor: 100, discountReason: "Loyal\u0000customer" })).expect(400);
    expect(r.body.code).toBe("validation_failed");
    const id1 = await draft();
    await patch("mgrA", `/quotes/${id1}`, { discountMinor: 100, discountReason: "Loyal\u0000customer" }).expect(400);
    expect(await owner.quote.count({ where: { companyId: F.company } })).toBe(before + 1);
  });
  it("STAFF still may not discount (403 before the reason rule)", async () => {
    const r = await post("staff1", "/quotes", base({ leadId: P.lead, discountMinor: 100, discountReason: REASON })).expect(403);
    expect(r.body.code).toBe("quote_needs_manager");
  });
  it("the public page never shows the reason", async () => {
    const q = await draft({ discountMinor: 10_000, discountReason: REASON, addressId: P.home });
    const sent = await post("mgrA", `/quotes/${q}/send`, {}).expect(200);
    const text = JSON.stringify((await http().get(`/public/quotes/${sent.body.publicToken}`).expect(200)).body);
    for (const secret of [REASON, P.home, "Mabini", ACCESS_NOTES]) expect(text, secret).not.toContain(secret);
  });
});

describe("quote address", () => {
  it("a manager saves a live address of the customer; GET returns its id only", async () => {
    const q = await draft({ addressId: P.home });
    const r = await get("mgrA", `/quotes/${q}`).expect(200);
    expect(r.body.addressId).toBe(P.home);
    expect(JSON.stringify(r.body)).not.toContain(ACCESS_NOTES);
    const audit = await owner.auditLog.findFirst({ where: { entity: "quote", entityId: q, action: "CREATE", after: { path: ["addressId"], equals: P.home } } });
    expect(audit).not.toBeNull();
  });
  it("another customer's, a deleted, another city's, another company's or an unknown address: one 422, same words", async () => {
    const bodies = [];
    for (const addressId of [P.neighbours, P.gone, P.cityB, P.foreignAddr, P.unknown]) {
      const r = await post("mgrA", "/quotes", base({ addressId })).expect(422);
      bodies.push({ code: r.body.code, detail: r.body.detail });
    }
    expect(new Set(bodies.map((b) => JSON.stringify(b))).size).toBe(1);
    expect(bodies[0]).toEqual({ code: "address_not_found", detail: "That address is not one of this customer's saved addresses." });
  });
  it("cross-city: manager B cannot attach a city A address to a city B quote, nor see city A's quote", async () => {
    const r = await post("mgrB", "/quotes", { cityId: F.cityB, customerId: P.customerB, lines: [{ priceItemId: P.price, qty: 1 }], addressId: P.home }).expect(422);
    expect(r.body.code).toBe("address_not_found");
    const qa = await draft({ addressId: P.home });
    await patch("mgrB", `/quotes/${qa}`, { addressId: null }).expect(404);
    expect((await owner.quote.findUnique({ where: { id: qa } }))?.addressId).toBe(P.home);
  });
  it("STAFF cannot choose an address (SEC-39), so a STAFF quote carries none", async () => {
    const r = await post("staff1", "/quotes", base({ leadId: P.lead, addressId: P.home })).expect(403);
    expect(r.body.code).toBe("quote_address_needs_manager");
    const ok = await post("staff1", "/quotes", base({ leadId: P.lead })).expect(201);
    expect(ok.body.addressId).toBeNull();
    await patch("staff1", `/quotes/${ok.body.id}`, { addressId: P.home }).expect(403);
    await get("staff1", `/customers/${P.customer}/addresses`).expect(403);
  });
  it("STAFF reading a manager's quote on their lead sees the address id, never its notes or contact", async () => {
    const q = await draft({ leadId: P.lead, addressId: P.home });
    const r = await get("staff1", `/quotes/${q}`).expect(200);
    expect(r.body.addressId).toBe(P.home);
    for (const secret of [ACCESS_NOTES, "Mabini", "Teresa\""]) expect(JSON.stringify(r.body), secret).not.toContain(secret);
    await get("staff2", `/quotes/${q}`).expect(404); // not their lead (SEC-17)
  });
});

describe("editing a draft (PATCH /quotes/:id)", () => {
  it("sets the discount with a reason, then dropping the discount drops the reason; totals follow", async () => {
    const q = await draft();
    const a = await patch("mgrA", `/quotes/${q}`, { discountMinor: 20_000, discountReason: REASON }).expect(200);
    expect(a.body).toMatchObject({ discountMinor: 20_000, discountReason: REASON, subtotalMinor: 500_000, taxMinor: 57_600, totalMinor: 537_600 });
    const b = await patch("mgrA", `/quotes/${q}`, { discountMinor: 0 }).expect(200);
    expect(b.body).toMatchObject({ discountMinor: 0, discountReason: null, totalMinor: 560_000 });
    const audit = await owner.auditLog.findFirst({ where: { entity: "quote", entityId: q, action: "UPDATE", before: { path: ["discountReason"], equals: REASON } } });
    expect(audit).not.toBeNull();
  });
  it("refuses a discount without a reason, a reason without a discount, and clearing the reason of a discount", async () => {
    const q = await draft();
    expect((await patch("mgrA", `/quotes/${q}`, { discountMinor: 100 }).expect(422)).body.code).toBe("discount_reason_required");
    expect((await patch("mgrA", `/quotes/${q}`, { discountReason: REASON }).expect(422)).body.code).toBe("discount_reason_without_discount");
    await patch("mgrA", `/quotes/${q}`, { discountMinor: 100, discountReason: REASON }).expect(200);
    expect((await patch("mgrA", `/quotes/${q}`, { discountReason: null }).expect(422)).body.code).toBe("discount_reason_required");
    await patch("mgrA", `/quotes/${q}`, {}).expect(400);
  });
  it("changes, checks and clears the address", async () => {
    const q = await draft({ addressId: P.home });
    expect((await patch("mgrA", `/quotes/${q}`, { addressId: P.office }).expect(200)).body.addressId).toBe(P.office);
    expect((await patch("mgrA", `/quotes/${q}`, { addressId: P.neighbours }).expect(422)).body.code).toBe("address_not_found");
    expect((await patch("mgrA", `/quotes/${q}`, { addressId: null }).expect(200)).body.addressId).toBeNull();
  });
  it("STAFF edit their lead's draft from the price list, nothing more", async () => {
    const q = (await post("staff1", "/quotes", base({ leadId: P.lead })).expect(201)).body.id;
    expect((await patch("staff1", `/quotes/${q}`, { lines: [{ priceItemId: P.price, qty: 3 }] }).expect(200)).body.subtotalMinor).toBe(750_000);
    expect((await patch("staff1", `/quotes/${q}`, { discountMinor: 100, discountReason: REASON }).expect(403)).body.code).toBe("quote_needs_manager");
    await patch("staff1", `/quotes/${q}`, { lines: [{ description: "Special", unitPriceMinor: 1, qty: 1 }] }).expect(403);
    await patch("staff2", `/quotes/${q}`, { lines: [{ priceItemId: P.price, qty: 1 }] }).expect(404);
  });
  it("a sent, accepted or declined quote is frozen: 409 quote_frozen and the row does not change", async () => {
    const sent = await draft({ discountMinor: 10_000, discountReason: REASON, addressId: P.home });
    const s = await post("mgrA", `/quotes/${sent}/send`, {}).expect(200);
    const acc = await accepted({ addressId: P.home });
    const dec = await draft();
    const d = await post("mgrA", `/quotes/${dec}/send`, {}).expect(200);
    await http().post(`/public/quotes/${d.body.publicToken}/decline`).send({}).expect(200);
    for (const q of [sent, acc, dec]) {
      const before = await owner.quote.findUnique({ where: { id: q } });
      for (const body of [{ discountReason: "Changed my mind" }, { addressId: P.office }, { addressId: null }, { lines: [{ priceItemId: P.price, qty: 9 }] }]) {
        const r = await patch("mgrA", `/quotes/${q}`, body).expect(409);
        expect(r.body.code).toBe("quote_frozen");
      }
      const after = await owner.quote.findUnique({ where: { id: q } });
      expect(after).toMatchObject({ discountReason: before?.discountReason, addressId: before?.addressId, totalMinor: before?.totalMinor, status: before?.status });
    }
    expect(s.body.status).toBe("SENT");
  });
});

describe("the database backstop answers the same (real Postgres errors through mapDatabaseError)", () => {
  const caught = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (err) {
      return mapDatabaseError(err);
    }
    throw new Error("expected the database to refuse");
  };
  it("address of another customer or deleted: 422 address_not_found (trigger)", async () => {
    const q = await draft();
    expect(await caught(() => owner.quote.update({ where: { id: q }, data: { addressId: P.neighbours } }))).toMatchObject({ status: 422, code: "address_not_found" });
    expect(await caught(() => owner.quote.update({ where: { id: q }, data: { addressId: P.gone } }))).toMatchObject({ status: 422, code: "address_not_found" });
  });
  it("address of another city or company: 422 address_not_found (foreign key)", async () => {
    const q = await draft();
    expect(await caught(() => owner.quote.update({ where: { id: q }, data: { addressId: P.cityB } }))).toMatchObject({ status: 422, code: "address_not_found" });
    expect(await caught(() => owner.quote.update({ where: { id: q }, data: { addressId: P.foreignAddr } }))).toMatchObject({ status: 422, code: "address_not_found" });
  });
  it("reason too short: 422 discount_reason_invalid (CHECK); frozen edit: 409 quote_frozen; hard delete in use: 409 still_in_use", async () => {
    const q = await draft({ addressId: P.home });
    expect(await caught(() => owner.quote.update({ where: { id: q }, data: { discountMinor: 100, discountReason: "ab" } }))).toMatchObject({ status: 422, code: "discount_reason_invalid" });
    await post("mgrA", `/quotes/${q}/send`, {}).expect(200);
    expect(await caught(() => owner.quote.update({ where: { id: q }, data: { addressId: P.office } }))).toMatchObject({ status: 409, code: "quote_frozen" });
    expect(await caught(() => owner.address.delete({ where: { id: P.home } }))).toMatchObject({ status: 409, code: "still_in_use" });
  });
});

describe("booking an accepted quote", () => {
  it("defaults to the quote's address", async () => {
    const q = await accepted({ addressId: P.home });
    const r = await post("mgrA", "/bookings", { quoteId: q, startsAt: START }).expect(201);
    expect((await owner.booking.findUnique({ where: { id: r.body.bookingId } }))?.addressId).toBe(P.home);
  });
  it("a manager may still choose another saved address, or a new one", async () => {
    const q = await accepted({ addressId: P.home });
    const r = await post("mgrA", "/bookings", { quoteId: q, addressId: P.office, startsAt: "2027-01-12T02:00:00.000Z" }).expect(201);
    expect((await owner.booking.findUnique({ where: { id: r.body.bookingId } }))?.addressId).toBe(P.office);
    const q2 = await accepted({ addressId: P.home });
    const n = await post("mgrA", "/bookings", { quoteId: q2, address: { line1: "20 New Rd", postcode: "6000" }, startsAt: "2027-01-13T02:00:00.000Z" }).expect(201);
    expect((await owner.booking.findUnique({ where: { id: n.body.bookingId } }))?.addressId).not.toBe(P.home);
  });
  it("no address sent and none on the quote, or the quote's address deleted since: 422 address_required", async () => {
    const q = await accepted();
    expect((await post("mgrA", "/bookings", { quoteId: q, startsAt: "2027-01-14T02:00:00.000Z" }).expect(422)).body.code).toBe("address_required");
    const q2 = await accepted({ addressId: P.office });
    await owner.address.update({ where: { id: P.office }, data: { deletedAt: new Date() } });
    expect((await post("mgrA", "/bookings", { quoteId: q2, startsAt: "2027-01-14T02:00:00.000Z" }).expect(422)).body.code).toBe("address_required");
    await owner.address.update({ where: { id: P.office }, data: { deletedAt: null } });
  });
  it("sending both addressId and address is a 400", async () => {
    const q = await accepted({ addressId: P.home });
    await post("mgrA", "/bookings", { quoteId: q, addressId: P.home, address: { line1: "1 X St", postcode: "6000" }, startsAt: START }).expect(400);
  });
});
