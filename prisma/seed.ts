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
const ROUTING_RULE_VERSION = 1;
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
  type Person = { id: string; role: "ADMIN" | "CITY_MANAGER" | "STAFF" | "SUBCONTRACTOR"; cityIdx: number[]; serviceIdx: number[]; weight: number; capacity: number; name: string };
  const people: Person[] = [];
  const userRows: Prisma.UserCreateManyInput[] = [];
  let pn = 0;
  const addPerson = (role: Person["role"], cityIdx: number[], serviceIdx: number[], extra: Partial<Prisma.UserCreateManyInput> = {}) => {
    pn++;
    const name = personName();
    const id = uid("user", pn);
    const [first = "x", last = "y"] = name.toLowerCase().split(" ");
    people.push({ id, role, cityIdx, serviceIdx, weight: int(1, 3), capacity: 0, name });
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
    people[people.length - 1]!.capacity = userRows[userRows.length - 1]!.leadCapacity as number;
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
  type Cand = { userId: string; name: string; eligible: boolean; selected: boolean; reasons: string[]; capacity: number; weight: number };
  /** Candidate list for lead_routing_decisions.candidates: everyone considered, with the reasons. */
  const candidatesFor = (pool: Person[], chosen: Person, excluded?: Person): Cand[] =>
    pool.map((p) => ({
      userId: p.id, name: p.name, eligible: p.id !== excluded?.id, selected: p.id === chosen.id,
      reasons: p.id === excluded?.id ? ["already tried: no first contact within the SLA"]
        : p.id === chosen.id ? ["city match", "service match", "within capacity", `round-robin turn (weight ${p.weight})`]
        : ["city match", "service match", "within capacity", "not their turn in the round-robin"],
      capacity: p.capacity, weight: p.weight,
    }));
  const explainInitial = (p: Person, ms: number, eligibleCount: number) =>
    `Assigned to ${p.name} in ${(ms / 1000).toFixed(1)}s: city + service + capacity, round-robin (weight ${p.weight}, ${eligibleCount} eligible)`;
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
    const reassigned = slaBreached && pool.length > 1;
    let finalOwner = owner;
    let slaBreachedAt: number | null = null;
    let currentSlaDue = slaDueAt;
    if (reassigned) {
      // SLA breach: reassigned to the next eligible person, who gets a fresh SLA window
      const next = pool.find((p) => p.id !== owner!.id)!;
      finalOwner = next;
      slaBreachedAt = createdAt + (SLA_MINUTES + 1) * MIN;
      currentSlaDue = slaBreachedAt + SLA_MINUTES * MIN;
      L.routing.push({ id: uid("routing", `${n}-0`), companyId, cityId: city.id, leadId, assigneeId: owner!.id, rule: "city+service+capacity+round-robin", ruleVersion: ROUTING_RULE_VERSION, kind: "INITIAL", explanation: explainInitial(owner!, decidedIn, pool.length), candidates: candidatesFor(pool, owner!), detail: { candidates: pool.length }, decidedInMs: decidedIn, createdAt: at(createdAt + decidedIn) });
      L.routing.push({ id: uid("routing", `${n}-1`), companyId, cityId: city.id, leadId, assigneeId: next.id, previousAssigneeId: owner!.id, rule: "sla-breach-reassign", ruleVersion: ROUTING_RULE_VERSION, kind: "SLA_BREACH", explanation: `Reassigned to ${next.name}: ${owner!.name} made no first contact within ${SLA_MINUTES} minutes`, candidates: candidatesFor(pool, next, owner!), detail: { from: owner!.id, slaMinutes: SLA_MINUTES }, reason: `No first contact within ${SLA_MINUTES} minutes`, createdAt: at(slaBreachedAt) });
    } else if (owner) {
      L.routing.push({ id: uid("routing", `${n}-0`), companyId, cityId: city.id, leadId, assigneeId: owner.id, rule: pool.length ? "city+service+capacity+round-robin" : "city-manager-fallback", ruleVersion: ROUTING_RULE_VERSION, kind: pool.length ? "INITIAL" : "ESCALATED", explanation: pool.length ? explainInitial(owner, decidedIn, pool.length) : `No eligible staff for this service in ${city.name}: sent to the city manager ${owner.name}`, candidates: pool.length ? candidatesFor(pool, owner) : [], detail: { candidates: pool.length, weight: owner.weight }, decidedInMs: decidedIn, createdAt: at(createdAt + decidedIn) });
    }
    const firstContactAt = contacted ? createdAt + (reassigned ? SLA_MINUTES + 2 + int(1, 10) : slaBreached ? SLA_MINUTES + int(1, 10) : int(2, 14)) * MIN : null;

    L.leads.push({
      id: leadId, companyId, cityId: city.id, serviceId: service.id, customerId: customer.id,
      name: contactName, phone: "+63 900 000 0000", email: null,
      message: chance(0.4) ? "Looking for a quote for this month." : null,
      channel, campaignId: campaign?.id ?? null,
      gclid: channel === "GOOGLE_ADS" ? `demo_gclid_${hex("g")}` : null,
      fbclid: channel === "META_ADS" ? `demo_fbclid_${hex("f")}` : null,
      ...utm, landingPage: `/book/${service.slug}?city=${city.slug}`, referrer: channel === "ORGANIC" ? "https://search.example.test/" : null,
      status, assigneeId: finalOwner?.id ?? null, slaDueAt: currentSlaDue ? at(currentSlaDue) : null, slaBreachedAt: slaBreachedAt ? at(slaBreachedAt) : null,
      firstContactAt: firstContactAt ? at(firstContactAt) : null,
      lostReason: status === "LOST" ? pick(["Went with another provider", "Price too high", "No response", "Not in service area"]) : null,
      createdAt: at(createdAt), updatedAt: at(createdAt),
    });

    // timeline: routing decisions, first reply, loss, occasional note
    for (const r of L.routing.filter((x) => x.leadId === leadId)) {
      if (r.kind === "SLA_BREACH") {
        L.events.push({ id: uid("levent", `${n}-s-${r.id}`), companyId, cityId: city.id, leadId, kind: "STATUS", at: at((r.createdAt as Date).getTime() - 1), text: `SLA breached: no first contact within ${SLA_MINUTES} minutes.`, actorId: null });
      }
      L.events.push({ id: uid("levent", `${n}-r-${r.id}`), companyId, cityId: city.id, leadId, kind: "ASSIGNED", at: r.createdAt as Date, text: r.explanation as string, actorId: null });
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

  // ───────── Phase 2 demo story (fixed ids, no PRNG, created after the bulk data) ─────────
  // Every lead here arrives with attribution; the story shows routing with a decision log, an overdue lead that the SLA
  // sweeper has not reached yet, a breach that WAS reassigned, a manual override, a returning customer matched by a
  // differently formatted phone (find-or-create) and a duplicate customer pair merged with app_merge_customers.
  const openLoad = new Map<string, number>();
  for (const l of L.leads) {
    if (l.assigneeId && ["NEW", "ASSIGNED", "CONTACTED", "QUOTED"].includes(l.status as string)) {
      openLoad.set(l.assigneeId as string, (openLoad.get(l.assigneeId as string) ?? 0) + 1);
    }
  }
  const candsWithLoad = (pool: Person[], chosen: Person, excluded?: Person) =>
    candidatesFor(pool, chosen, excluded).map((c) => ({ ...c, openLeads: openLoad.get(c.userId) ?? 0 }));
  const mgrOf = (ci: number) => people.find((p) => p.role === "CITY_MANAGER" && p.cityIdx.includes(ci))!;
  /** First service in this city with at least two eligible people, plus that pool (sorted by id for stability). */
  const twoIn = (ci: number) => {
    for (let si = 0; si < services.length; si++) {
      const pool = eligible(ci, si, ["STAFF", "CITY_MANAGER"]).sort((a, b) => a.id.localeCompare(b.id));
      if (pool.length >= 2) return { si, pool };
    }
    throw new Error(`seed: city ${ci} has no service with two eligible people`);
  };
  const T = (offsetMs: number) => at(ANCHOR + offsetMs);
  const addr = (cid: string, ci: number, n: number, name: string, createdAt: Date) => ({
    id: uid("address", `story-${n}`), companyId, cityId: cities[ci]!.id, customerId: cid, label: "Home",
    line1: `${10 + n} ${STREETS[n % STREETS.length]}, ${BARANGAYS[n % BARANGAYS.length]}`, postcode: `${CITIES[ci]!.code}01`, contactName: name, createdAt,
  });
  const storyCustomer = async (key: string, ci: number, name: string, phone: string, email: string | null, createdAt: Date) => {
    const id = uid("customer", `story-${key}`);
    await prisma.customer.create({ data: { id, companyId, cityId: cities[ci]!.id, name, phone, email, tags: [], createdAt } });
    return id;
  };
  type StoryLead = { key: string; ci: number; si: number; customerId: string; name: string; phone: string; email: string | null; createdAt: number;
    channel: "GOOGLE_ADS" | "META_ADS" | "ORGANIC" | "REFERRAL" | "DIRECT"; campaign?: string; utm: Record<string, string | null>; gclid?: string; fbclid?: string;
    landingPage: string; referrer?: string; message?: string; status: "NEW" | "ASSIGNED" | "CONTACTED" | "QUOTED" | "BOOKED" | "LOST"; assignee: Person | null;
    slaDueAt: number | null; firstContactAt?: number; slaBreachedAt?: number; lostReason?: string };
  const storyLead = async (x: StoryLead) => {
    const id = uid("lead", `story-${x.key}`);
    await prisma.lead.create({
      data: {
        id, companyId, cityId: cities[x.ci]!.id, serviceId: services[x.si]!.id, customerId: x.customerId, name: x.name, phone: x.phone, email: x.email,
        message: x.message ?? null, channel: x.channel, campaignId: x.campaign ? camp.find((c) => c.n === x.campaign)!.id : null,
        gclid: x.gclid ?? null, fbclid: x.fbclid ?? null, utmSource: x.utm.utmSource ?? null, utmMedium: x.utm.utmMedium ?? null,
        utmCampaign: x.utm.utmCampaign ?? null, utmTerm: x.utm.utmTerm ?? null, utmContent: x.utm.utmContent ?? null, landingPage: x.landingPage,
        referrer: x.referrer ?? null, status: x.status, assigneeId: x.assignee?.id ?? null, slaDueAt: x.slaDueAt === null ? null : at(x.slaDueAt),
        firstContactAt: x.firstContactAt ? at(x.firstContactAt) : null, slaBreachedAt: x.slaBreachedAt ? at(x.slaBreachedAt) : null,
        lostReason: x.lostReason ?? null, createdAt: at(x.createdAt), updatedAt: at(x.createdAt),
      },
    });
    return id;
  };
  const decision = (key: string, leadId: string, ci: number, d: Omit<Prisma.LeadRoutingDecisionUncheckedCreateInput, "id" | "companyId" | "cityId" | "leadId" | "rule" | "ruleVersion"> & { rule?: string }) =>
    prisma.leadRoutingDecision.create({ data: { id: uid("routing", `story-${key}`), companyId, cityId: cities[ci]!.id, leadId, ruleVersion: ROUTING_RULE_VERSION, rule: "city+service+capacity+round-robin", ...d } });
  const ev = (key: string, leadId: string, ci: number, kind: "ASSIGNED" | "REPLIED" | "STATUS" | "NOTE", when: number, text: string, actorId: string | null): Prisma.LeadEventCreateManyInput =>
    ({ id: uid("levent", `story-${key}`), companyId, cityId: cities[ci]!.id, leadId, kind, at: at(when), text, actorId });
  const storyEvents: Prisma.LeadEventCreateManyInput[] = [];
  // Sent-messages log rows for the story (demo provider: nothing is really sent). Fixed ids, explicit timestamps.
  const storyMessages: Prisma.MessageCreateManyInput[] = [];
  const msg = (key: string, ci: number, m: Omit<Prisma.MessageCreateManyInput, "id" | "companyId" | "cityId" | "createdAt"> & { when: number }) => {
    const { when, ...rest } = m;
    storyMessages.push({
      id: uid("message", `story-${key}`), companyId, cityId: cities[ci]!.id, createdAt: at(when),
      sentAt: rest.status === "SENT" || rest.status === "DELIVERED" ? at(when) : null, ...rest,
    });
  };
  const utmGoogle = (campaignName: string, term: string) => ({ utmSource: "google", utmMedium: "cpc", utmCampaign: campaignName, utmTerm: term });

  // 1. A returning customer. First touch was an organic blog visit 26 days ago (lost on price); today she comes back from a
  //    Google ad and types her number as 0900 003 0001. find-or-create matches her by phone: no second customer.
  {
    const ci = 0, { si, pool } = twoIn(0);
    const rheaCreated = at(ANCHOR - 26 * DAY);
    const rhea = await storyCustomer("rhea", ci, "Rhea Imperial", "+63 900 003 0001", "rhea.imperial.s1@example.test", rheaCreated);
    await prisma.address.create({ data: addr(rhea, ci, 1, "Rhea Imperial", rheaCreated) });
    const old = await storyLead({
      key: "rhea-old", ci, si: 1, customerId: rhea, name: "Rhea Imperial", phone: "+63 900 003 0001", email: "rhea.imperial.s1@example.test",
      createdAt: ANCHOR - 26 * DAY, channel: "ORGANIC", utm: { utmSource: "google", utmMedium: "organic" }, landingPage: "/blog/deep-clean-checklist",
      referrer: "https://search.example.test/", status: "LOST", assignee: pool[0]!, slaDueAt: ANCHOR - 26 * DAY + SLA_MINUTES * MIN,
      firstContactAt: ANCHOR - 26 * DAY + 9 * MIN, lostReason: "Price too high",
    });
    await decision("rhea-old", old, ci, { assigneeId: pool[0]!.id, kind: "INITIAL", decidedInMs: 5200, createdAt: at(ANCHOR - 26 * DAY + 5200), explanation: explainInitial(pool[0]!, 5200, pool.length), candidates: candsWithLoad(pool, pool[0]!), detail: { candidates: pool.length } });
    storyEvents.push(ev("rhea-old-a", old, ci, "ASSIGNED", ANCHOR - 26 * DAY + 5200, explainInitial(pool[0]!, 5200, pool.length), null),
      ev("rhea-old-r", old, ci, "REPLIED", ANCHOR - 26 * DAY + 9 * MIN, "First contact made by phone.", pool[0]!.id),
      ev("rhea-old-l", old, ci, "STATUS", ANCHOR - 26 * DAY + 2 * HOUR, "Marked lost: Price too high", pool[0]!.id));

    const arrivedAt = ANCHOR - 8 * MIN;
    const [m] = await prisma.$queryRaw<{ customerId: string; created: boolean; matchedBy: string | null }[]>`
      SELECT "customerId", "created", "matchedBy" FROM app_customer_find_or_create(
        ${companyId}::uuid, ${cities[ci]!.id}::uuid, 'Rhea Imperial', '0900 003 0001', 'RHEA.IMPERIAL.S1@example.test', ${at(arrivedAt)}::timestamptz)`;
    if (!m || m.created || m.customerId !== rhea || m.matchedBy !== "PHONE") throw new Error(`seed: find-or-create did not match the returning customer: ${JSON.stringify(m)}`);
    const next = pool[1]!;
    const fresh = await storyLead({
      key: "rhea-new", ci, si, customerId: m.customerId, name: "Rhea Imperial", phone: "0900 003 0001", email: "RHEA.IMPERIAL.S1@example.test",
      createdAt: arrivedAt, channel: "GOOGLE_ADS", campaign: "google-search-santa-aurelia", gclid: "demo_gclid_story_rhea",
      utm: { ...utmGoogle("google-search-santa-aurelia", `${services[si]!.slug.replace(/-/g, " ")} santa aurelia`), utmContent: "headline-b" },
      landingPage: `/book/${services[si]!.slug}?city=${CITIES[ci].slug}`, message: "Back again, can I get a quote for this month?",
      status: "ASSIGNED", assignee: next, slaDueAt: arrivedAt + SLA_MINUTES * MIN,
    });
    await decision("rhea-new", fresh, ci, { assigneeId: next.id, kind: "INITIAL", decidedInMs: 4200, createdAt: at(arrivedAt + 4200), explanation: explainInitial(next, 4200, pool.length), candidates: candsWithLoad(pool, next), detail: { candidates: pool.length, matchedCustomerBy: "PHONE" } });
    storyEvents.push(ev("rhea-new-s", fresh, ci, "STATUS", arrivedAt, "Lead received from the website form. Matched the existing customer by phone.", null),
      ev("rhea-new-a", fresh, ci, "ASSIGNED", arrivedAt + 4200, explainInitial(next, 4200, pool.length), null));
  }

  // 2. OVERDUE and not yet swept: assigned 42 minutes ago, due 27 minutes ago, nobody has called. slaBreachedAt is NULL, so the
  //    SLA sweeper still has to find it and reassign it (live demo: run the sweep and watch it move).
  {
    const ci = 1, { si, pool } = twoIn(1);
    const created = ANCHOR - 42 * MIN;
    const cust = await storyCustomer("dindo", ci, "Dindo Fajardo", "+63 900 003 0004", "dindo.fajardo.s2@example.test", T(-42 * MIN));
    await prisma.address.create({ data: addr(cust, ci, 2, "Dindo Fajardo", T(-42 * MIN)) });
    const owner = pool[0]!;
    const lead = await storyLead({
      key: "dindo", ci, si, customerId: cust, name: "Dindo Fajardo", phone: "+63 900 003 0004", email: "dindo.fajardo.s2@example.test", createdAt: created,
      channel: "META_ADS", campaign: "meta-summer-offer", fbclid: "demo_fbclid_story_dindo",
      utm: { utmSource: "facebook", utmMedium: "cpc", utmCampaign: "meta-summer-offer", utmContent: "video-1" }, landingPage: `/book/${services[si]!.slug}?city=${CITIES[ci].slug}`,
      status: "ASSIGNED", assignee: owner, slaDueAt: created + SLA_MINUTES * MIN,
    });
    await decision("dindo", lead, ci, { assigneeId: owner.id, kind: "INITIAL", decidedInMs: 6100, createdAt: at(created + 6100), explanation: explainInitial(owner, 6100, pool.length), candidates: candsWithLoad(pool, owner), detail: { candidates: pool.length } });
    storyEvents.push(ev("dindo-s", lead, ci, "STATUS", created, "Lead received from the website form.", null), ev("dindo-a", lead, ci, "ASSIGNED", created + 6100, explainInitial(owner, 6100, pool.length), null));
    msg("dindo-assigned", ci, {
      when: created + 6200, kind: "LEAD_ASSIGNED", channel: "IN_APP", status: "SENT", template: "lead.assigned", recipientUserId: owner.id,
      subject: "New lead: Dindo Fajardo", body: `A new lead from Meta ads is yours: Dindo Fajardo. Please make first contact within ${SLA_MINUTES} minutes.`,
      leadId: lead, dedupeKey: `lead-assigned:${lead}:${created + 6100}`,
    });
  }

  // 3. Breached AND reassigned: the first owner did not call within 15 minutes, the sweeper moved it, the new owner called.
  {
    const ci = 2, { si, pool } = twoIn(2);
    const created = ANCHOR - 95 * MIN, breachedAt = created + (SLA_MINUTES + 1) * MIN;
    const first = pool[0]!, second = pool[1]!;
    const cust = await storyCustomer("liza", ci, "Liza Quiambao", "+63 900 003 0005", null, T(-95 * MIN));
    await prisma.address.create({ data: addr(cust, ci, 3, "Liza Quiambao", T(-95 * MIN)) });
    const lead = await storyLead({
      key: "liza", ci, si, customerId: cust, name: "Liza Quiambao", phone: "+63 900 003 0005", email: null, createdAt: created,
      channel: "GOOGLE_ADS", campaign: "google-brand", gclid: "demo_gclid_story_liza", utm: utmGoogle("google-brand", "lumbayan cleaning"),
      landingPage: `/book/${services[si]!.slug}?city=${CITIES[ci].slug}`, status: "CONTACTED", assignee: second,
      slaDueAt: breachedAt + SLA_MINUTES * MIN, slaBreachedAt: breachedAt, firstContactAt: breachedAt + 5 * MIN,
    });
    await decision("liza-0", lead, ci, { assigneeId: first.id, kind: "INITIAL", decidedInMs: 4000, createdAt: at(created + 4000), explanation: explainInitial(first, 4000, pool.length), candidates: candsWithLoad(pool, first), detail: { candidates: pool.length } });
    await decision("liza-1", lead, ci, { assigneeId: second.id, previousAssigneeId: first.id, kind: "SLA_BREACH", rule: "sla-breach-reassign", reason: `No first contact within ${SLA_MINUTES} minutes`,
      explanation: `Reassigned to ${second.name}: ${first.name} made no first contact within ${SLA_MINUTES} minutes`, candidates: candsWithLoad(pool, second, first), detail: { from: first.id, slaMinutes: SLA_MINUTES, lateByMs: MIN }, createdAt: at(breachedAt) });
    const mgr = mgrOf(ci);
    storyEvents.push(ev("liza-s", lead, ci, "STATUS", created, "Lead received from the website form.", null), ev("liza-a0", lead, ci, "ASSIGNED", created + 4000, explainInitial(first, 4000, pool.length), null),
      ev("liza-b", lead, ci, "STATUS", breachedAt - 1, `SLA breached: no first contact within ${SLA_MINUTES} minutes.`, null),
      ev("liza-a1", lead, ci, "ASSIGNED", breachedAt, `Reassigned to ${second.name}: ${first.name} made no first contact within ${SLA_MINUTES} minutes`, null),
      ev("liza-n", lead, ci, "NOTE", breachedAt + 1, `${mgr.name} (city manager) was notified of the breach.`, null),
      ev("liza-r", lead, ci, "REPLIED", breachedAt + 5 * MIN, "First contact made by phone.", second.id));
    msg("liza-assigned", ci, {
      when: created + 4100, kind: "LEAD_ASSIGNED", channel: "IN_APP", status: "SENT", template: "lead.assigned", recipientUserId: first.id,
      subject: "New lead: Liza Quiambao", body: `A new lead from Google ads is yours: Liza Quiambao. Please make first contact within ${SLA_MINUTES} minutes.`,
      leadId: lead, dedupeKey: `lead-assigned:${lead}:${created + 4000}`,
    });
    msg("liza-sla-alert", ci, {
      when: breachedAt + 100, kind: "SLA_BREACH_ALERT", channel: "EMAIL", status: "SENT", template: "sla.breach.manager", recipientUserId: mgr.id, recipientMasked: "city manager",
      subject: "Lead waited too long: Liza Quiambao", body: `${first.name} did not contact Liza Quiambao within ${SLA_MINUTES} minutes. The lead was moved to ${second.name}.`,
      leadId: lead, dedupeKey: `sla-alert:${lead}:${created + SLA_MINUTES * MIN}`,
    });
    msg("liza-reassigned", ci, {
      when: breachedAt + 200, kind: "LEAD_REASSIGNED", channel: "SMS", status: "SENT", template: "lead.reassigned", recipientUserId: second.id,
      body: `Lead Liza Quiambao was moved to you because ${first.name} did not make contact in time. Please call now.`,
      leadId: lead, dedupeKey: `lead-reassigned:${lead}:${breachedAt}`,
    });
    msg("liza-first-response", ci, {
      when: breachedAt + 5 * MIN + 1000, kind: "FIRST_RESPONSE", channel: "SMS", status: "SENT", template: "customer.first-response", recipientCustomerId: cust,
      recipientMasked: "+63 900 *** 0005", body: `Hi Liza, this is ${second.name} from the cleaning team. Thanks for reaching out. We just tried your number and can book a visit when you are ready.`,
      leadId: lead, actorId: second.id,
    });
  }

  // 4. A manager override: the lead was routed automatically, then moved by hand at the customer's request.
  {
    const ci = 3, { si, pool } = twoIn(3);
    const created = ANCHOR - 3 * HOUR, first = pool[0]!, second = pool[1]!, mgr = mgrOf(ci);
    const cust = await storyCustomer("nena", ci, "Nena Tolentino", "+63 900 003 0006", "nena.tolentino.s4@example.test", T(-3 * HOUR));
    await prisma.address.create({ data: addr(cust, ci, 4, "Nena Tolentino", T(-3 * HOUR)) });
    const lead = await storyLead({
      key: "nena", ci, si, customerId: cust, name: "Nena Tolentino", phone: "+63 900 003 0006", email: "nena.tolentino.s4@example.test", createdAt: created,
      channel: "REFERRAL", utm: { utmSource: "referral", utmMedium: "referral" }, landingPage: `/book/${services[si]!.slug}?city=${CITIES[ci].slug}`,
      message: "My neighbour recommended your team.", status: "CONTACTED", assignee: second, slaDueAt: created + SLA_MINUTES * MIN, firstContactAt: created + 28 * MIN,
    });
    await decision("nena-0", lead, ci, { assigneeId: first.id, kind: "INITIAL", decidedInMs: 3900, createdAt: at(created + 3900), explanation: explainInitial(first, 3900, pool.length), candidates: candsWithLoad(pool, first), detail: { candidates: pool.length } });
    await decision("nena-1", lead, ci, { assigneeId: second.id, previousAssigneeId: first.id, actorId: mgr.id, kind: "MANUAL", rule: "manual-override", reason: "Customer asked for a named cleaner",
      explanation: `${mgr.name} moved the lead from ${first.name} to ${second.name}: customer asked for a named cleaner`, candidates: candsWithLoad(pool, second, first), detail: { overriddenBy: mgr.id }, createdAt: at(created + 12 * MIN) });
    storyEvents.push(ev("nena-s", lead, ci, "STATUS", created, "Lead received from the website form.", null), ev("nena-a0", lead, ci, "ASSIGNED", created + 3900, explainInitial(first, 3900, pool.length), null),
      ev("nena-a1", lead, ci, "ASSIGNED", created + 12 * MIN, `${mgr.name} moved the lead from ${first.name} to ${second.name}: customer asked for a named cleaner`, mgr.id),
      ev("nena-r", lead, ci, "REPLIED", created + 28 * MIN, "First contact made by phone.", second.id));
    msg("nena-reassigned", ci, {
      when: created + 12 * MIN + 500, kind: "LEAD_REASSIGNED", channel: "IN_APP", status: "SENT", template: "lead.reassigned", recipientUserId: second.id,
      subject: "Lead moved to you: Nena Tolentino", body: `${mgr.name} moved Nena Tolentino to you at the customer's request.`,
      leadId: lead, actorId: mgr.id,
    });
    // A failed first attempt and its retry, so the failed-delivery list has something to show.
    msg("nena-first-response-1", ci, {
      when: created + 29 * MIN, kind: "FIRST_RESPONSE", channel: "EMAIL", status: "FAILED", template: "customer.first-response", recipientCustomerId: cust,
      recipientMasked: "ne***@example.test", subject: "Thanks for contacting us", body: `Hi Nena, thanks for reaching out. ${second.name} just called and will send your quote soon.`,
      leadId: lead, failureReason: "Mailbox full (simulated by the demo provider)", attempt: 1, dedupeKey: `first-response:${lead}:1`,
    });
    msg("nena-first-response-2", ci, {
      when: created + 35 * MIN, kind: "FIRST_RESPONSE", channel: "EMAIL", status: "SENT", template: "customer.first-response", recipientCustomerId: cust,
      recipientMasked: "ne***@example.test", subject: "Thanks for contacting us", body: `Hi Nena, thanks for reaching out. ${second.name} just called and will send your quote soon.`,
      leadId: lead, attempt: 2, dedupeKey: `first-response:${lead}:2`,
    });
  }

  // 5. A duplicate customer pair that gets merged: the same person, two phone numbers (Port Marisol). The older record
  //    (organic, 60 days ago) holds a quote and a note; the survivor came later from Google. Merged with the real function, so
  //    leads, quote, address and notes follow, the survivor adopts the earlier first touch, and an audit row is written.
  {
    const ci = 1, { si, pool } = twoIn(1), mgr = mgrOf(ci), owner = pool[pool.length - 1]!;
    const oldAt = ANCHOR - 60 * DAY, newAt = ANCHOR - 40 * DAY;
    const keep = await storyCustomer("ramil-a", ci, "Ramil Navarro", "+63 900 003 0002", "ramil.navarro.s5@example.test", at(newAt));
    const dupe = await storyCustomer("ramil-b", ci, "Ramil Navarro", "+63 900 003 0003", null, at(oldAt));
    await prisma.address.createMany({ data: [addr(keep, ci, 5, "Ramil Navarro", at(newAt)), addr(dupe, ci, 6, "Ramil Navarro", at(oldAt))] });
    const lOld = await storyLead({
      key: "ramil-old", ci, si, customerId: dupe, name: "Ramil Navarro", phone: "+63 900 003 0003", email: null, createdAt: oldAt, channel: "ORGANIC",
      utm: { utmSource: "google", utmMedium: "organic" }, landingPage: "/", referrer: "https://search.example.test/", status: "QUOTED", assignee: owner,
      slaDueAt: oldAt + SLA_MINUTES * MIN, firstContactAt: oldAt + 6 * MIN,
    });
    await storyLead({
      key: "ramil-new", ci, si, customerId: keep, name: "Ramil Navarro", phone: "+63 900 003 0002", email: "ramil.navarro.s5@example.test", createdAt: newAt, channel: "GOOGLE_ADS",
      campaign: "google-search-port-marisol", gclid: "demo_gclid_story_ramil", utm: utmGoogle("google-search-port-marisol", `${services[si]!.slug.replace(/-/g, " ")} port marisol`),
      landingPage: `/book/${services[si]!.slug}?city=${CITIES[ci].slug}`, status: "LOST", assignee: owner, slaDueAt: newAt + SLA_MINUTES * MIN,
      firstContactAt: newAt + 4 * MIN, lostReason: "No response",
    });
    const base = prices.filter((p) => p.serviceId === services[si]!.id && p.kind === "BASE")[0]!;
    const t = computeTotals({ lines: [{ quantity: 1, unitPriceMinor: base.unit }], discountMinor: 0, vatRateBps: VAT_RATE_BPS });
    await prisma.quote.create({
      data: {
        id: uid("quote", "story-ramil"), companyId, cityId: cities[ci]!.id, leadId: lOld, customerId: dupe, currency: CURRENCY, status: "SENT",
        lines: [{ priceItemId: base.id, description: base.name, qty: 1, unitPriceMinor: base.unit, totalMinor: base.unit }],
        subtotalMinor: t.subtotalMinor, discountMinor: t.discountMinor, taxMinor: t.taxMinor, totalMinor: t.totalMinor,
        publicToken: quoteToken("story-ramil"), validUntil: at(oldAt + 14 * DAY), sentAt: at(oldAt + HOUR), createdAt: at(oldAt + HOUR), updatedAt: at(oldAt + HOUR),
      },
    });
    await prisma.customerNote.create({ data: { id: uid("cnote", "story-ramil"), companyId, cityId: cities[ci]!.id, customerId: dupe, body: "Called from his office line. Prefers to be called after 5pm.", authorId: mgr.id, createdAt: at(oldAt + 2 * HOUR) } });
    storyEvents.push(ev("ramil-old-s", lOld, ci, "STATUS", oldAt, "Lead received from the website form.", null), ev("ramil-old-q", lOld, ci, "STATUS", oldAt + HOUR, "Quote sent.", owner.id));
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.company_id', ${companyId}, true), set_config('app.user_id', '', true), set_config('app.role', 'SYSTEM', true), set_config('app.city_ids', '', true)`;
      await tx.$queryRaw`SELECT app_merge_customers(${keep}::uuid, ${dupe}::uuid, 'Same person, second phone number', ${at(ANCHOR - 2 * HOUR)}::timestamptz)`;
    });
  }
  await insert(storyEvents, (c) => prisma.leadEvent.createMany({ data: c }));
  await prisma.message.createMany({ data: storyMessages });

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
      `${L.jobs.length} jobs, ${L.invoices.length} invoices, ${L.payments.length} payments, ${L.events.length} lead events, ${L.notes.length} customer notes ` +
      `(+ Phase 2 story: 4 routed leads, 1 returning customer matched by phone, 1 merged duplicate pair, ${storyMessages.length} sent messages)`,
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
