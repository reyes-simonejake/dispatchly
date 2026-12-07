/**
 * Deterministic, fictional demo seed.
 *  - Seeded PRNG + fixed "now" (ANCHOR) + hash-derived UUIDs: same output on every run.
 *  - Invented Philippine company, cities and people (names are random pairings of common given names and surnames,
 *    not real individuals). Emails use the reserved example.test domain; phone numbers are +63 numbers in the
 *    unassigned 900 prefix (+63 900 xxx xxxx). No real people, companies or branding.
 *  - Money: PHP in centavos (integer minor units). Quote/invoice totals come from computeTotals() in
 *    @dispatchly/shared at 12% VAT, so rows satisfy the DB CHECKs and equal what the API computes.
 *  - Runs as the DB owner (bypasses RLS). Resets first, so it is safe to re-run.
 *  - Needs @dispatchly/shared built (the `seed` script builds it first).
 *
 *   pnpm --filter @dispatchly/db seed
 */
import { createHash, createHmac, randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { PrismaClient, Prisma } from "@prisma/client";
import { computeTotals, CURRENCY, VAT_RATE_BPS } from "@dispatchly/shared";
import { isLocalTarget, resetDatabase } from "./db-reset.ts";

// ───────── determinism helpers ─────────
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(20260601);
const int = (min: number, max: number) => Math.floor(rnd() * (max - min + 1)) + min;
const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rnd() * arr.length)] as T;
const chance = (p: number) => rnd() < p;
function weighted<T>(items: readonly (readonly [T, number])[]): T {
  const total = items.reduce((s, [, w]) => s + w, 0);
  let r = rnd() * total;
  for (const [v, w] of items) {
    if ((r -= w) < 0) return v;
  }
  return items[items.length - 1]![0];
}
function uid(kind: string, n: number | string): string {
  const h = createHash("sha1").update(`dispatchly-seed:${kind}:${n}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** Fixed "now" for all seeded data (UTC). */
const ANCHOR = Date.UTC(2026, 5, 1, 9, 0, 0);
const at = (ms: number) => new Date(ms);
const chunks = <T>(a: T[], n = 500): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n));
  return out;
};
async function insert<T>(rows: T[], fn: (c: T[]) => Promise<unknown>) {
  for (const c of chunks(rows)) await fn(c);
}

// ───────── invented vocab ─────────
const FIRST = ["Marlo", "Jessa", "Rhea", "Dindo", "Liza", "Nilo", "Aileen", "Benjie", "Carla", "Joel", "Mylene", "Rico", "Tess", "Wilma", "Ramil", "Gina", "Alvin", "Cherry", "Noel", "Maricel", "Edgar", "Joyce", "Ronnie", "Faith", "Lando", "Bea", "Dodong", "Ana", "Rommel", "Nena"];
const LAST = ["Alcantara", "Bautista", "Calderon", "Dimaculangan", "Evangelista", "Fajardo", "Guevarra", "Hilario", "Imperial", "Javier", "Katigbak", "Lumibao", "Manalastas", "Navarro", "Ocampo", "Pangilinan", "Quiambao", "Ramos", "Salvador", "Tolentino"];
const personName = () => `${pick(FIRST)} ${pick(LAST)}`;
const STREETS = ["Dahlia Street", "Kamagong Road", "Ilang-Ilang Avenue", "Narra Lane", "Acacia Drive", "Banaba Street", "Yakal Road", "Molave Street"];
const BARANGAYS = ["Brgy. Maliwanag", "Brgy. Matahimik", "Brgy. Mapayapa", "Brgy. Masagana", "Brgy. Maunlad"];

// Invented cities. serviceAreaCodes are made-up 4-digit postal prefixes.
const CITIES = [
  { slug: "santa-aurelia", name: "Santa Aurelia", code: "91" },
  { slug: "port-marisol", name: "Port Marisol", code: "92" },
  { slug: "san-isidoro", name: "San Isidoro", code: "93" },
  { slug: "tanaw-bay", name: "Tanaw Bay", code: "94" },
] as const;
const TIMEZONE = "Asia/Manila";

/** Base price list in PESOS per size (small, medium, large), within the demo price bands. Converted to centavos below. */
const SERVICES = [
  { slug: "regular-clean", name: "Regular Home Clean", mins: 120, pesos: [1200, 1700, 2400] },
  { slug: "deep-clean", name: "Deep Clean", mins: 240, pesos: [3500, 5000, 7000] },
  { slug: "end-of-tenancy", name: "End of Tenancy Clean", mins: 300, pesos: [6000, 8500, 12000] },
  { slug: "carpet-care", name: "Carpet Care", mins: 120, pesos: [1800, 3000, 4500] },
  { slug: "window-clean", name: "Window Clean", mins: 90, pesos: [1000, 1800, 3000] },
  { slug: "office-clean", name: "Office Clean", mins: 180, pesos: [4000, 8000, 15000] },
] as const;
const SIZE_LABELS = ["Small (1-2 bed)", "Medium (3 bed)", "Large (4+ bed)"] as const;
const pesos = (n: number) => n * 100; // pesos -> centavos

const CHECKLIST = ["Arrive and walk-through", "Kitchen surfaces and sink", "Bathroom and toilet", "Floors vacuumed and mopped", "Final photo and customer sign-off"];

// DEMO ONLY. Every seeded user shares the fictional password "demo-password" (argon2id, fixed salt so the seed stays
// deterministic) and nobody has 2FA enrolled. That is acceptable for a local database full of invented people and
// nothing else: never load this seed into a database that holds real data, and never expose it on the internet with
// real admin powers. Guard: on a NON-local database (only reachable with ALLOW_REMOTE_RESET=1, a dev or throwaway
// branch) the ADMIN account gets an unusable hash, so it cannot sign in at all, unless SEED_DEMO_ADMIN_LOGIN=1 is set
// on purpose. Managers, staff and subcontractors keep the demo password (their reach is limited by role and city).
const DEMO_PASSWORD_HASH =
  "$argon2id$v=19$m=19456,t=2,p=1$ZGlzcGF0Y2hseS1kZW1vLXNhbHQ$Qsc70KeVcXlc+oh1mapatrwJotcqQX16Vby5s0qgXew";
/** Not an argon2 string: password verification against it fails for every input. */
const UNUSABLE_PASSWORD_HASH = "!seed-admin-login-disabled-on-non-local-database";
const passwordHashFor = (role: string): string =>
  role === "ADMIN" && !isLocalTarget() && process.env.SEED_DEMO_ADMIN_LOGIN !== "1" ? UNUSABLE_PASSWORD_HASH : DEMO_PASSWORD_HASH;

// Quote public tokens are capabilities (they open a customer's quote page), so they must not be computable from
// anything public. They are an HMAC of the quote number under SEED_TOKEN_SECRET (>= 16 chars): the same secret gives
// the same tokens, so a reseed with the secret set is repeatable. Without it the secret is random per run, so the
// tokens are unguessable but differ between runs. (A secret committed to this public repo would protect nothing.)
const SEED_TOKEN_SECRET = process.env.SEED_TOKEN_SECRET ?? randomBytes(32).toString("hex");
if (process.env.SEED_TOKEN_SECRET !== undefined && process.env.SEED_TOKEN_SECRET.length < 16) {
  throw new Error("SEED_TOKEN_SECRET must be at least 16 characters");
}
const quoteToken = (n: number | string): string =>
  createHmac("sha256", SEED_TOKEN_SECRET).update(`quote-token:${n}`).digest("base64url");

const SLA_MINUTES = 15; // = companies.leadSlaMinutes below
const COMPANY_SLUG = "lumbayan-demo";
/** Fictional public widget key (random-looking, not a secret, derived so the seed stays deterministic). */
const WIDGET_KEY = `wk_${createHash("sha1").update("dispatchly-seed:widget-key").digest("hex").slice(0, 32)}`;

/**
 * users.workingHours contract (see the working_hours_shape migration): { mon: [["08:00","12:00"],["13:00","17:00"]], ... }
 * in the user's city timezone (Asia/Manila). Office roles Mon-Fri; crew vary (Mon-Fri, Tue-Sat) and subcontractors work 3 days.
 */
function workingHoursFor(role: string, n: number): Prisma.InputJsonValue {
  const split = [["08:00", "12:00"], ["13:00", "17:00"]];
  const office = [["09:00", "18:00"]];
  const days = (keys: string[], iv: string[][]) => Object.fromEntries(keys.map((k) => [k, iv]));
  if (role === "ADMIN" || role === "CITY_MANAGER") return days(["mon", "tue", "wed", "thu", "fri"], office);
  if (role === "STAFF") return days(n % 3 === 0 ? ["tue", "wed", "thu", "fri", "sat"] : ["mon", "tue", "wed", "thu", "fri"], split);
  return days(n % 2 === 0 ? ["mon", "wed", "fri"] : ["tue", "thu", "sat"], [["08:00", "16:00"]]);
}

export async function seed(prisma: PrismaClient): Promise<void> {
  await resetDatabase(prisma);

  // ───────── company, cities, services, prices ─────────
  const companyId = uid("company", 1);
  await prisma.company.create({
    data: { id: companyId, name: "Lumbayan Demo Cleaning Co.", slug: COMPANY_SLUG, widgetKey: WIDGET_KEY, currency: CURRENCY, leadSlaMinutes: SLA_MINUTES },
  });

  const cities = CITIES.map((c, i) => ({ ...c, id: uid("city", i) }));
  await prisma.city.createMany({
    data: cities.map((c) => ({
      id: c.id, companyId, name: c.name, slug: c.slug, timezone: TIMEZONE,
      serviceAreaCodes: [`${c.code}01`, `${c.code}02`, `${c.code}03`],
    })),
  });
  // Company default city (composite FK (defaultCityId, id) -> cities (id, companyId): the city must be the company's own).
  await prisma.$executeRaw`UPDATE "companies" SET "defaultCityId" = ${cities[0]!.id}::uuid WHERE "id" = ${companyId}::uuid`;

  const services = SERVICES.map((s, i) => ({ ...s, id: uid("service", i) }));
  await prisma.service.createMany({
    data: services.map((s) => ({ id: s.id, companyId, name: s.name, slug: s.slug, defaultDurationMin: s.mins })),
  });

  type Price = { id: string; serviceId: string; kind: "BASE" | "ADDON"; name: string; unit: number };
  const prices: Price[] = [];
  for (const s of services) {
    s.pesos.forEach((p, i) => prices.push({ id: uid("price", `${s.slug}-b${i}`), serviceId: s.id, kind: "BASE", name: `${s.name}: ${SIZE_LABELS[i]}`, unit: pesos(p) }));
    prices.push({ id: uid("price", `${s.slug}-a0`), serviceId: s.id, kind: "ADDON", name: "Inside fridge", unit: pesos(300) });
    prices.push({ id: uid("price", `${s.slug}-a1`), serviceId: s.id, kind: "ADDON", name: "Eco products", unit: pesos(200) });
  }
  await prisma.priceItem.createMany({
    data: prices.map((p) => ({
      id: p.id, companyId, serviceId: p.serviceId, kind: p.kind, name: p.name,
      sizeLabel: p.kind === "BASE" ? p.name.split(": ")[1] : null, unitPriceMinor: p.unit,
    })),
  });

  // ───────── people: 1 admin, 4 city managers, 14 staff, 6 subcontractors = 25 ─────────
  type Person = { id: string; role: "ADMIN" | "CITY_MANAGER" | "STAFF" | "SUBCONTRACTOR"; cityIdx: number[]; serviceIdx: number[]; weight: number; name: string };
  const people: Person[] = [];
  const userRows: Prisma.UserCreateManyInput[] = [];
  let pn = 0;
  const addPerson = (role: Person["role"], cityIdx: number[], serviceIdx: number[], extra: Partial<Prisma.UserCreateManyInput> = {}) => {
    pn++;
    const name = personName();
    const id = uid("user", pn);
    const [first = "x", last = "y"] = name.toLowerCase().split(" ");
    people.push({ id, role, cityIdx, serviceIdx, weight: int(1, 3), name });
    userRows.push({
      id, companyId, email: `${first}.${last}.${pn}@example.test`, name,
      phone: `+63 900 001 ${String(pn).padStart(4, "0")}`, passwordHash: passwordHashFor(role), role,
      payType: role === "SUBCONTRACTOR" ? "PER_JOB" : role === "STAFF" ? "HOURLY" : "SALARY",
      rateMinor: role === "STAFF" ? int(pesos(80), pesos(150)) : role === "SUBCONTRACTOR" ? int(pesos(150), pesos(250)) : null,
      leadCapacity: role === "STAFF" || role === "CITY_MANAGER" ? int(6, 14) : 0,
      routingWeight: people[people.length - 1]!.weight,
      workingHours: workingHoursFor(role, pn),
      ...extra,
    });
  };
  const allSvc = services.map((_, i) => i);
  addPerson("ADMIN", [0, 1, 2, 3], allSvc);
  cities.forEach((_, ci) => addPerson("CITY_MANAGER", [ci], allSvc));
  const staffPerCity = [4, 4, 3, 3];
  staffPerCity.forEach((n, ci) => {
    for (let k = 0; k < n; k++) {
      const svc = allSvc.filter(() => chance(0.65));
      addPerson("STAFF", k === 0 && ci < 2 ? [ci, (ci + 1) % 4] : [ci], svc.length ? svc : [0, 1]);
    }
  });
  [0, 0, 1, 2, 2, 3].forEach((ci, k) => {
    const exp = ANCHOR + (k === 1 ? 20 : k === 4 ? -5 : int(60, 300)) * DAY; // one expiring soon, one expired
    addPerson("SUBCONTRACTOR", [ci], [0, 1, 2, 3].slice(0, int(2, 4)), { insuranceExpiresAt: at(exp), idVerifiedAt: at(ANCHOR - int(60, 400) * DAY) });
  });
  await prisma.user.createMany({ data: userRows });
  await prisma.userCity.createMany({
    data: people.flatMap((p) => p.cityIdx.map((ci) => ({ userId: p.id, cityId: cities[ci]!.id, companyId }))),
  });
  await prisma.userService.createMany({
    data: people.flatMap((p) => p.serviceIdx.map((si) => ({ userId: p.id, serviceId: services[si]!.id, companyId }))),
  });

  // ───────── campaigns and daily spend (90 days) ─────────
  const campaigns = [
    { n: "google-search-santa-aurelia", name: "Google Search: Santa Aurelia", ch: "GOOGLE_ADS", city: 0, daily: pesos(1200) },
    { n: "google-search-port-marisol", name: "Google Search: Port Marisol", ch: "GOOGLE_ADS", city: 1, daily: pesos(1000) },
    { n: "google-brand", name: "Google Brand Terms", ch: "GOOGLE_ADS", city: null, daily: pesos(500) },
    { n: "meta-summer-offer", name: "Meta Summer Deep Clean Offer", ch: "META_ADS", city: null, daily: pesos(900) },
    { n: "meta-retarget", name: "Meta Retargeting", ch: "META_ADS", city: 2, daily: pesos(400) },
    { n: "friends-referral", name: "Neighbour Referral Scheme", ch: "REFERRAL", city: null, daily: 0 },
  ] as const;
  const camp = campaigns.map((c, i) => ({ ...c, id: uid("campaign", i) }));
  await prisma.campaign.createMany({
    data: camp.map((c) => ({
      id: c.id, companyId, cityId: c.city === null ? null : cities[c.city]!.id, name: c.name, channel: c.ch,
      utmCampaign: c.n, startsOn: at(ANCHOR - 120 * DAY),
    })),
  });
  const spend: Prisma.AdSpendCreateManyInput[] = [];
  for (const c of camp.filter((x) => x.daily > 0)) {
    for (let d = 90; d >= 1; d--) {
      const clicks = int(10, 60);
      spend.push({
        id: uid("spend", `${c.n}-${d}`), companyId, cityId: c.city === null ? null : cities[c.city]!.id, campaignId: c.id,
        day: new Date(Date.UTC(2026, 5, 1) - d * DAY), amountMinor: Math.round(c.daily * (0.7 + rnd() * 0.6)),
        impressions: clicks * int(12, 30), clicks,
      });
    }
  }
  await insert(spend, (c) => prisma.adSpend.createMany({ data: c }));

  // ───────── commission rules (effective-dated) ─────────
  await prisma.commissionRule.createMany({
    data: [
      { id: uid("rule", 1), companyId, role: "STAFF", kind: "PERCENT", rateBps: 800, effectiveFrom: at(Date.UTC(2025, 0, 1)), effectiveTo: at(Date.UTC(2026, 2, 1)) },
      { id: uid("rule", 2), companyId, role: "STAFF", kind: "PERCENT", rateBps: 1000, effectiveFrom: at(Date.UTC(2026, 2, 1)) },
      { id: uid("rule", 3), companyId, serviceId: services[1]!.id, role: "STAFF", kind: "PERCENT", rateBps: 1200, effectiveFrom: at(Date.UTC(2026, 3, 15)) },
      { id: uid("rule", 4), companyId, role: "CITY_MANAGER", kind: "TIERED", tiers: [{ fromMinor: 0, toMinor: pesos(50000), rateBps: 200 }, { fromMinor: pesos(50000), toMinor: null, rateBps: 350 }], effectiveFrom: at(Date.UTC(2025, 0, 1)) },
      { id: uid("rule", 5), companyId, role: "SUBCONTRACTOR", kind: "FLAT", flatMinor: pesos(100), effectiveFrom: at(Date.UTC(2025, 0, 1)) },
    ],
  });

  // ───────── customers, addresses, leads, routing, quotes, bookings, jobs ─────────
  const L = { customers: [] as Prisma.CustomerCreateManyInput[], addresses: [] as Prisma.AddressCreateManyInput[], leads: [] as Prisma.LeadCreateManyInput[], routing: [] as Prisma.LeadRoutingDecisionCreateManyInput[], quotes: [] as Prisma.QuoteCreateManyInput[], bookings: [] as Prisma.BookingCreateManyInput[], jobs: [] as Prisma.JobCreateManyInput[], assigns: [] as Prisma.JobAssignmentCreateManyInput[], checklist: [] as Prisma.ChecklistItemCreateManyInput[], invoices: [] as Prisma.InvoiceCreateManyInput[], lines: [] as Prisma.InvoiceLineCreateManyInput[], payments: [] as Prisma.PaymentCreateManyInput[], events: [] as Prisma.LeadEventCreateManyInput[], notes: [] as Prisma.CustomerNoteCreateManyInput[] };
  const personById = new Map(people.map((p) => [p.id, p]));
  const NOTE_TEXTS = ["Prefers morning visits.", "Has two cats; keep doors closed.", "Pays by bank transfer; send the invoice by email.", "Gate guard must be told before arrival.", "Asked about a recurring weekly clean."];
  const customersByCity: { id: string; addressId: string; name: string }[][] = cities.map(() => []);
  const rrCounter: Record<string, number> = {};
  const jobStatusUpdates: Record<string, string[]> = { IN_PROGRESS: [], DONE: [], PAID: [], CANCELLED: [] };
  let custN = 0, jobN = 0, invN = 0, payN = 0;

  const eligible = (ci: number, si: number, roles: Person["role"][]) =>
    people.filter((p) => roles.includes(p.role) && p.cityIdx.includes(ci) && p.serviceIdx.includes(si));
  const roundRobin = (key: string, pool: Person[]): Person => {
    const weighted = pool.flatMap((p) => Array<Person>(p.weight).fill(p));
    const n = (rrCounter[key] = (rrCounter[key] ?? 0) + 1);
    return weighted[n % weighted.length]!;
  };

  const LEADS = 300;
  for (let n = 0; n < LEADS; n++) {
    const recent = n >= LEADS - 12; // the inbox always has a few fresh leads
    const ageMs = recent ? int(20, 150) * MIN : Math.floor((1 - Math.pow(rnd(), 0.8)) * 90 * DAY) + 3 * HOUR;
    const createdAt = ANCHOR - ageMs;
    const ci = weighted([[0, 35], [1, 28], [2, 20], [3, 17]] as const);
    const city = cities[ci]!;
    const si = weighted([[0, 32], [1, 20], [2, 14], [3, 10], [4, 9], [5, 15]] as const);
    const service = services[si]!;

    // attribution (first touch)
    const cityCamps = camp.filter((c) => c.city === ci || c.city === null);
    const channel = weighted([["GOOGLE_ADS", 34], ["META_ADS", 24], ["ORGANIC", 22], ["REFERRAL", 8], ["DIRECT", 12]] as const);
    const chCamps = cityCamps.filter((c) => c.ch === channel);
    const campaign = chCamps.length ? pick(chCamps) : null;
    const utm = campaign
      ? { utmSource: channel === "GOOGLE_ADS" ? "google" : channel === "META_ADS" ? "facebook" : "referral", utmMedium: channel === "REFERRAL" ? "referral" : "cpc", utmCampaign: campaign.n, utmTerm: channel === "GOOGLE_ADS" ? `${service.slug.replace(/-/g, " ")} ${city.name.toLowerCase()}` : null }
      : { utmSource: channel === "ORGANIC" ? "google" : null, utmMedium: channel === "ORGANIC" ? "organic" : null, utmCampaign: null, utmTerm: null };
    const hex = (k: string) => createHash("sha1").update(`${k}${n}`).digest("hex").slice(0, 22);

    // customer: ~15% repeat customers in the same city
    let customer = customersByCity[ci]!.length > 8 && chance(0.15) ? pick(customersByCity[ci]!) : null;
    const contactName = customer?.name ?? personName();
    if (!customer) {
      custN++;
      const cid = uid("customer", custN), aid = uid("address", custN);
      const phone = `+63 900 002 ${String(custN).padStart(4, "0")}`;
      const [f = "x", l = "y"] = contactName.toLowerCase().split(" ");
      const email = chance(0.85) ? `${f}.${l}.${custN}@example.test` : null;
      L.customers.push({ id: cid, companyId, cityId: city.id, name: contactName, phone, phoneNorm: phone.replace(/\s/g, ""), email, emailNorm: email, tags: chance(0.1) ? ["vip"] : [], createdAt: at(createdAt) });
      L.addresses.push({ id: aid, companyId, cityId: city.id, customerId: cid, label: "Home", line1: `${int(1, 240)} ${pick(STREETS)}, ${pick(BARANGAYS)}`, postcode: `${city.code}0${int(1, 3)}`, contactName, accessNotes: chance(0.3) ? "Ring the gate bell; guard keeps the spare key" : null, createdAt: at(createdAt) });
      if (chance(0.12)) {
        const mgr = people.find((p) => p.role === "CITY_MANAGER" && p.cityIdx.includes(ci))!;
        L.notes.push({ id: uid("cnote", custN), companyId, cityId: city.id, customerId: cid, body: pick(NOTE_TEXTS), authorId: mgr.id, createdAt: at(createdAt + int(1, 20) * HOUR) });
      }
      customer = { id: cid, addressId: aid, name: contactName };
      customersByCity[ci]!.push(customer);
    }

    // outcome by age
    const ageDays = ageMs / DAY;
    let status: "NEW" | "ASSIGNED" | "CONTACTED" | "QUOTED" | "BOOKED" | "LOST";
    if (ageDays < 0.1 && chance(0.7)) status = "NEW";
    else if (ageDays < 1) status = weighted([["ASSIGNED", 4], ["CONTACTED", 3], ["QUOTED", 2], ["BOOKED", 1], ["LOST", 1]] as const);
    else if (ageDays < 7) status = weighted([["CONTACTED", 2], ["QUOTED", 3], ["BOOKED", 4], ["LOST", 3]] as const);
    else status = weighted([["QUOTED", 1], ["BOOKED", 5], ["LOST", 4]] as const);

    const leadId = uid("lead", n);
    const pool = eligible(ci, si, ["STAFF", "CITY_MANAGER"]);
    const fallback = people.filter((p) => p.role === "CITY_MANAGER" && p.cityIdx.includes(ci));
    const owner = status === "NEW" ? null : roundRobin(`${ci}-${si}`, pool.length ? pool : fallback);
    const slaDueAt = owner ? createdAt + SLA_MINUTES * MIN : null;
    const decidedIn = int(2_000, 20_000);
    const contacted = status === "CONTACTED" || status === "QUOTED" || status === "BOOKED" || status === "LOST";
    const slaBreached = owner !== null && contacted && chance(0.07);
    let finalOwner = owner;
    if (slaBreached && pool.length > 1) {
      // SLA breach: reassigned to the next eligible person
      const next = pool.find((p) => p.id !== owner!.id)!;
      finalOwner = next;
      L.routing.push({ id: uid("routing", `${n}-0`), companyId, cityId: city.id, leadId, assigneeId: owner!.id, rule: "city+service+capacity+round-robin", detail: { candidates: pool.length }, decidedInMs: decidedIn, createdAt: at(createdAt + decidedIn) });
      L.routing.push({ id: uid("routing", `${n}-1`), companyId, cityId: city.id, leadId, assigneeId: next.id, rule: "sla-breach-reassign", detail: { from: owner!.id, slaMinutes: SLA_MINUTES }, reason: `No first contact within ${SLA_MINUTES} minutes`, createdAt: at(createdAt + (SLA_MINUTES + 1) * MIN) });
    } else if (owner) {
      L.routing.push({ id: uid("routing", `${n}-0`), companyId, cityId: city.id, leadId, assigneeId: owner.id, rule: pool.length ? "city+service+capacity+round-robin" : "city-manager-fallback", detail: { candidates: pool.length, weight: owner.weight }, decidedInMs: decidedIn, createdAt: at(createdAt + decidedIn) });
    }
    const firstContactAt = contacted ? createdAt + (slaBreached ? SLA_MINUTES + int(1, 10) : int(2, 14)) * MIN : null;

    L.leads.push({
      id: leadId, companyId, cityId: city.id, serviceId: service.id, customerId: customer.id,
      name: contactName, phone: "+63 900 000 0000", email: null,
      message: chance(0.4) ? "Looking for a quote for this month." : null,
      channel, campaignId: campaign?.id ?? null,
      gclid: channel === "GOOGLE_ADS" ? `demo_gclid_${hex("g")}` : null,
      fbclid: channel === "META_ADS" ? `demo_fbclid_${hex("f")}` : null,
      ...utm, landingPage: `/book/${service.slug}?city=${city.slug}`, referrer: channel === "ORGANIC" ? "https://search.example.test/" : null,
      status, assigneeId: finalOwner?.id ?? null, slaDueAt: slaDueAt ? at(slaDueAt) : null,
      firstContactAt: firstContactAt ? at(firstContactAt) : null,
      lostReason: status === "LOST" ? pick(["Went with another provider", "Price too high", "No response", "Not in service area"]) : null,
      createdAt: at(createdAt), updatedAt: at(createdAt),
    });

    // timeline: routing decisions, first reply, loss, occasional note
    for (const r of L.routing.filter((x) => x.leadId === leadId)) {
      L.events.push({ id: uid("levent", `${n}-r-${r.id}`), companyId, cityId: city.id, leadId, kind: "ASSIGNED", at: r.createdAt as Date, text: `Routed to ${personById.get(r.assigneeId as string)?.name ?? "nobody"} (${r.rule})`, actorId: null });
    }
    if (firstContactAt && finalOwner) {
      L.events.push({ id: uid("levent", `${n}-c`), companyId, cityId: city.id, leadId, kind: "REPLIED", at: at(firstContactAt), text: "First contact made by phone.", actorId: finalOwner.id });
    }
    if (status === "LOST" && finalOwner) {
      L.events.push({ id: uid("levent", `${n}-l`), companyId, cityId: city.id, leadId, kind: "STATUS", at: at((firstContactAt ?? createdAt) + HOUR), text: `Marked lost: ${L.leads[L.leads.length - 1]!.lostReason}`, actorId: finalOwner.id });
    }
    if (finalOwner && chance(0.15)) {
      L.events.push({ id: uid("levent", `${n}-n`), companyId, cityId: city.id, leadId, kind: "NOTE", at: at((firstContactAt ?? createdAt) + 5 * MIN), text: pick(NOTE_TEXTS), actorId: finalOwner.id });
    }

    if (status !== "QUOTED" && status !== "BOOKED") continue;

    // quote from price list
    const bases = prices.filter((p) => p.serviceId === service.id && p.kind === "BASE");
    const base = pick(bases);
    const addons = prices.filter((p) => p.serviceId === service.id && p.kind === "ADDON").filter(() => chance(0.35));
    const lines = [base, ...addons].map((p) => ({ priceItemId: p.id, description: p.name, qty: 1, unitPriceMinor: p.unit, totalMinor: p.unit }));
    const grossMinor = lines.reduce((s, l) => s + l.totalMinor, 0);
    const discountWanted = chance(0.2) ? Math.round((grossMinor * 10) / 100) : 0;
    // The ONLY place totals are computed: same function as the API (12% VAT on subtotal - discount, half away from zero).
    const { subtotalMinor: subtotal, discountMinor: discount, taxMinor: tax, totalMinor: total } = computeTotals({
      lines: lines.map((l) => ({ quantity: l.qty, unitPriceMinor: l.unitPriceMinor })),
      discountMinor: discountWanted,
      vatRateBps: VAT_RATE_BPS,
    });
    const quoteId = uid("quote", n);
    const quoteAt = Math.min((firstContactAt ?? createdAt) + int(10, 180) * MIN, ANCHOR - 2 * MIN);
    L.quotes.push({
      id: quoteId, companyId, cityId: city.id, leadId, customerId: customer.id, currency: CURRENCY,
      status: status === "BOOKED" ? "ACCEPTED" : "SENT", lines, subtotalMinor: subtotal, discountMinor: discount, taxMinor: tax, totalMinor: total,
      publicToken: quoteToken(n), validUntil: at(quoteAt + 14 * DAY), sentAt: at(quoteAt),
      acceptedAt: status === "BOOKED" ? at(quoteAt + int(1, 48) * HOUR) : null, createdAt: at(quoteAt), updatedAt: at(quoteAt),
    });
    if (finalOwner) {
      L.events.push({ id: uid("levent", `${n}-q`), companyId, cityId: city.id, leadId, kind: "STATUS", at: at(quoteAt), text: "Quote sent.", actorId: finalOwner.id });
      if (status === "BOOKED") L.events.push({ id: uid("levent", `${n}-b`), companyId, cityId: city.id, leadId, kind: "STATUS", at: at(Math.min(quoteAt + int(1, 48) * HOUR, ANCHOR)), text: "Quote accepted; booked.", actorId: finalOwner.id });
    }
    if (status !== "BOOKED") continue;

    // booking and job
    const live = n % 20 === 7; // a few jobs on site right now for the dispatch board
    // Whole hours between 08:00 and 16:00 Manila time (00:00-08:00 UTC), 1-9 days after the quote.
    const startsAt = live ? ANCHOR - 40 * MIN : Math.floor((quoteAt + int(1, 9) * DAY) / DAY) * DAY + int(0, 8) * HOUR;
    const endsAt = startsAt + service.mins * MIN;
    const bookingId = uid("booking", n);
    const cancelled = !live && chance(0.06);
    L.bookings.push({
      id: bookingId, companyId, cityId: city.id, quoteId, customerId: customer.id, addressId: customer.addressId,
      status: cancelled ? "CANCELLED" : "CONFIRMED", startsAt: at(startsAt), endsAt: at(endsAt),
      recurrence: chance(0.12) ? pick(["WEEKLY", "FORTNIGHTLY", "MONTHLY"] as const) : "NONE", createdAt: at(quoteAt + HOUR), updatedAt: at(quoteAt + HOUR),
    });
    jobN++;
    const jobId = uid("job", jobN);
    let jStatus: "SCHEDULED" | "IN_PROGRESS" | "DONE" | "PAID" | "CANCELLED";
    if (cancelled) jStatus = "CANCELLED";
    else if (endsAt < ANCHOR) jStatus = chance(0.75) ? "PAID" : "DONE";
    else if (startsAt < ANCHOR) jStatus = "IN_PROGRESS";
    else jStatus = "SCHEDULED";
    const finished = jStatus === "DONE" || jStatus === "PAID";
    L.jobs.push({
      id: jobId, companyId, cityId: city.id, serviceId: service.id, customerId: customer.id, addressId: customer.addressId, bookingId,
      status: "SCHEDULED", // real status applied after children exist (job status trigger enforces rule 3)
      scheduledStart: at(startsAt), scheduledEnd: at(endsAt),
      startedAt: finished || jStatus === "IN_PROGRESS" ? at(startsAt + int(0, 10) * MIN) : null,
      completedAt: finished ? at(endsAt + int(-10, 25) * MIN) : null,
      onSiteMinutes: finished ? service.mins + int(-15, 30) : null,
      customerConfirmedAt: finished ? at(endsAt + 30 * MIN) : null,
      createdAt: at(quoteAt + HOUR), updatedAt: at(quoteAt + HOUR),
    });
    if (jStatus !== "SCHEDULED") jobStatusUpdates[jStatus]!.push(jobId);

    // crew
    const crewPool = eligible(ci, si, ["STAFF"]);
    const lead = crewPool.length ? pick(crewPool) : people.find((p) => p.role === "STAFF" && p.cityIdx.includes(ci))!;
    L.assigns.push({ id: uid("assign", `${jobN}-0`), companyId, cityId: city.id, jobId, userId: lead.id, isLead: true });
    const subs = eligible(ci, si, ["SUBCONTRACTOR"]);
    if (subs.length && chance(0.4)) {
      L.assigns.push({ id: uid("assign", `${jobN}-1`), companyId, cityId: city.id, jobId, userId: pick(subs).id, isLead: false, payoutMinor: Math.round((subtotal * 0.45) / 100) * 100 });
    }

    // checklist
    CHECKLIST.forEach((label, i) => {
      const done = finished || (jStatus === "IN_PROGRESS" && i < int(1, 4));
      L.checklist.push({ id: uid("check", `${jobN}-${i}`), companyId, cityId: city.id, jobId, label, sort: i, done, doneAt: done ? at(startsAt + (i + 1) * 20 * MIN) : null, doneById: done ? lead.id : null });
    });

    // invoice for finished jobs
    if (finished) {
      invN++;
      const invoiceId = uid("invoice", invN);
      const issuedAt = endsAt + 2 * HOUR;
      const partial = jStatus === "DONE" && chance(0.2);
      const paid = jStatus === "PAID";
      const invStatus = paid ? "PAID" : partial ? "PART_PAID" : "SENT";
      const paidMinor = paid ? total : partial ? Math.round(total / 2) : 0;
      L.invoices.push({
        id: invoiceId, companyId, cityId: city.id, jobId, customerId: customer.id, currency: CURRENCY, number: `INV-${String(invN).padStart(6, "0")}`,
        status: invStatus, subtotalMinor: subtotal, discountMinor: discount, taxMinor: tax, totalMinor: total, paidMinor,
        issuedAt: at(issuedAt), dueAt: at(issuedAt + 14 * DAY), paidAt: paid ? at(Math.min(issuedAt + int(1, 6) * DAY, ANCHOR)) : null, createdAt: at(issuedAt), updatedAt: at(issuedAt),
      });
      lines.forEach((l, i) => L.lines.push({ id: uid("line", `${invN}-${i}`), companyId, cityId: city.id, invoiceId, description: l.description, quantity: 1, unitPriceMinor: l.unitPriceMinor, lineTotalMinor: l.totalMinor, sort: i }));
      // Discount is a separate column (total = subtotal + tax - discount); lines stay gross.
      if (paidMinor > 0) {
        payN++;
        L.payments.push({
          id: uid("payment", payN), companyId, cityId: city.id, invoiceId, status: "SUCCEEDED", method: pick(["CARD", "CARD", "CARD", "BANK_TRANSFER"] as const),
          amountMinor: paidMinor, providerRef: `pi_demo_${payN}`, providerEventId: `evt_demo_${payN}`, paidAt: at(Math.min(issuedAt + int(1, 6) * DAY, ANCHOR)), createdAt: at(issuedAt), updatedAt: at(issuedAt),
        });
      } else if (chance(0.08)) {
        payN++;
        L.payments.push({ id: uid("payment", payN), companyId, cityId: city.id, invoiceId, status: "FAILED", method: "CARD", amountMinor: total, providerRef: `pi_demo_${payN}`, providerEventId: `evt_demo_${payN}`, createdAt: at(issuedAt + DAY), updatedAt: at(issuedAt + DAY) });
      }
    }
  }

  // Leads were created with a placeholder phone; set the customer's phone for realism.
  const phoneByCustomer = new Map(L.customers.map((c) => [c.id, c.phone]));
  for (const l of L.leads) {
    l.phone = phoneByCustomer.get(l.customerId as string) ?? l.phone;
  }

  await insert(L.customers, (c) => prisma.customer.createMany({ data: c }));
  await insert(L.addresses, (c) => prisma.address.createMany({ data: c }));
  await insert(L.leads, (c) => prisma.lead.createMany({ data: c }));
  await insert(L.events, (c) => prisma.leadEvent.createMany({ data: c }));
  await insert(L.notes, (c) => prisma.customerNote.createMany({ data: c }));
  await insert(L.routing, (c) => prisma.leadRoutingDecision.createMany({ data: c }));
  await insert(L.quotes, (c) => prisma.quote.createMany({ data: c }));
  await insert(L.bookings, (c) => prisma.booking.createMany({ data: c }));
  await insert(L.jobs, (c) => prisma.job.createMany({ data: c }));
  await insert(L.assigns, (c) => prisma.jobAssignment.createMany({ data: c }));
  await insert(L.checklist, (c) => prisma.checklistItem.createMany({ data: c }));
  await insert(L.invoices, (c) => prisma.invoice.createMany({ data: c }));
  await insert(L.lines, (c) => prisma.invoiceLine.createMany({ data: c }));
  await insert(L.payments, (c) => prisma.payment.createMany({ data: c }));
  // Apply real job statuses last: the DB trigger checks checklist and payments exist.
  for (const status of ["IN_PROGRESS", "DONE", "PAID", "CANCELLED"] as const) {
    if (jobStatusUpdates[status]!.length) {
      await prisma.job.updateMany({ where: { id: { in: jobStatusUpdates[status]! } }, data: { status } });
    }
  }

  // Prisma stamps defaulted createdAt / @updatedAt with the real clock; pin them so the seed is byte-for-byte repeatable.
  const base = at(ANCHOR - 120 * DAY);
  for (const t of ["companies", "cities", "services", "price_items", "users", "campaigns", "ad_spends", "commission_rules", "job_assignments"]) {
    await prisma.$executeRawUnsafe(`UPDATE "${t}" SET "createdAt" = $1 WHERE "createdAt" > now() - interval '1 day'`, base);
  }
  for (const t of ["companies", "cities", "services", "price_items", "users", "campaigns", "customers", "addresses", "leads", "quotes", "bookings", "jobs", "invoices", "payments"]) {
    await prisma.$executeRawUnsafe(`UPDATE "${t}" SET "updatedAt" = "createdAt"`);
  }

  // ───────── audit log samples ─────────
  const admin = people[0]!;
  await prisma.auditLog.createMany({
    data: [
      { id: uid("audit", 1), companyId, actorId: admin.id, action: "LOGIN", entity: "user", entityId: admin.id, createdAt: at(ANCHOR - 2 * HOUR) },
      { id: uid("audit", 2), companyId, actorId: admin.id, action: "CREATE", entity: "commission_rule", entityId: uid("rule", 3), after: { rateBps: 1200 }, createdAt: at(Date.UTC(2026, 3, 10)) },
      { id: uid("audit", 3), companyId, actorId: people[1]!.id, cityId: cities[0]!.id, action: "OVERRIDE", entity: "lead", entityId: L.leads[0]!.id as string, before: { assigneeId: L.leads[0]!.assigneeId }, after: { assigneeId: people[5]!.id }, reason: "Customer asked for a named cleaner", createdAt: at(ANCHOR - 30 * DAY) },
    ],
  });

  if (process.env.SEED_TOKEN_SECRET === undefined) {
    console.log("note: SEED_TOKEN_SECRET is not set; quote public tokens are random for this run (set it for repeatable tokens)");
  }
  console.log(
    `seeded: 1 company, ${cities.length} cities, ${services.length} services, ${people.length} users, ${camp.length} campaigns, ` +
      `${spend.length} spend rows, ${L.customers.length} customers, ${L.leads.length} leads, ${L.quotes.length} quotes, ` +
      `${L.jobs.length} jobs, ${L.invoices.length} invoices, ${L.payments.length} payments, ${L.events.length} lead events, ${L.notes.length} customer notes`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const prisma = new PrismaClient();
  seed(prisma)
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
}
