/**
 * Deterministic, fictional demo seed.
 *  - Seeded PRNG + fixed "now" (ANCHOR, moved only by SEED_ANCHOR) + hash-derived UUIDs: same output on every run.
 *  - Invented Philippine company, cities and people (names are random pairings of common given names and surnames,
 *    not real individuals). Emails use the reserved example.test domain; phone numbers are +63 numbers in the
 *    unassigned 900 prefix (+63 900 xxx xxxx). No real people, companies or branding.
 *  - Money: PHP in centavos (integer minor units). Quote/invoice totals come from computeTotals() in
 *    @dispatchly/shared at 12% VAT, so rows satisfy the DB CHECKs and equal what the API computes.
 *  - Runs as the DB owner (bypasses RLS). Resets first, so it is safe to re-run.
 *  - Needs @dispatchly/shared built (the `seed` script builds it first).
 *  - Phase 3: no person is double-booked (the database refuses it), jobs step through the real state machine, and a fixed
 *    "working week" story (quotes in every state, a booking that collides with a job, one audited override, time off,
 *    photos) is added after the bulk data. Coordinates are invented (a made-up grid, not real places).
 *
 *   pnpm --filter @dispatchly/db seed
 */
import { createHash, createHmac, randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import { PrismaClient, Prisma } from "@prisma/client";
import { bpsOfMinor, computeTotals, CURRENCY, VAT_RATE_BPS } from "@dispatchly/shared";
import { isLocalTarget, resetDatabase } from "./db-reset.ts";
import { DEFAULT_ANCHOR, seedAnchor } from "./seed-anchor.ts";
import { seedPayroll } from "./seed-payroll.ts";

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
/** "Now" for all seeded data (UTC): fixed unless SEED_ANCHOR moves it, always a Monday 09:00. */
const ANCHOR = seedAnchor();
/** A calendar date of the default story, moved with the anchor (whole weeks, so weekdays hold). */
const storyDate = (y: number, m: number, d: number) => Date.UTC(y, m, d) + ANCHOR - DEFAULT_ANCHOR;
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
  { slug: "santa-aurelia", name: "Santa Aurelia", code: "91", bufferMin: 30 },
  { slug: "port-marisol", name: "Port Marisol", code: "92", bufferMin: 45 },
  { slug: "san-isidoro", name: "San Isidoro", code: "93", bufferMin: 30 },
  { slug: "tanaw-bay", name: "Tanaw Bay", code: "94", bufferMin: 20 },
] as const;
/** Invented city centres on a made-up grid (not real places); addresses scatter within about 6 km, derived from a hash (no PRNG). */
const CITY_GEO = [[10.0, 122.0], [10.9, 122.7], [11.8, 123.4], [12.7, 124.1]] as const;
function geo(ci: number, key: string | number): { latitude: number; longitude: number } {
  const h = createHash("sha1").update(`geo:${key}`).digest();
  const dx = (h.readUInt16BE(0) / 65535 - 0.5) * 0.12;
  const dy = (h.readUInt16BE(2) / 65535 - 0.5) * 0.12;
  const [lat, lng] = CITY_GEO[ci]!;
  return { latitude: Math.round((lat + dy) * 1e6) / 1e6, longitude: Math.round((lng + dx) * 1e6) / 1e6 };
}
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

/** Default checklist per service (templates). Five items each so every job keeps one shape; an item with `optional` need not be ticked for DONE. */
const CHECKLISTS: Record<string, { label: string; optional?: boolean }[]> = {
  "regular-clean": [{ label: "Arrive and walk-through" }, { label: "Kitchen surfaces and sink" }, { label: "Bathroom and toilet" }, { label: "Take out the trash (if the customer asks)", optional: true }, { label: "Final photo and customer sign-off" }],
  "deep-clean": [{ label: "Arrive and walk-through" }, { label: "Kitchen: oven front, hood and cabinets" }, { label: "Bathroom: grout, fixtures and mirrors" }, { label: "Floors scrubbed, edges and baseboards" }, { label: "Final photo and customer sign-off" }],
  "end-of-tenancy": [{ label: "Arrive, walk-through and meter photos" }, { label: "Kitchen and appliances inside and out" }, { label: "Bathrooms descaled" }, { label: "Windows, sills and door frames" }, { label: "Final photo and landlord or customer sign-off" }],
  "carpet-care": [{ label: "Arrive and check the fabric labels" }, { label: "Pre-treat stains" }, { label: "Steam clean" }, { label: "Furniture back in place", optional: true }, { label: "Final photo and customer sign-off" }],
  "window-clean": [{ label: "Arrive and walk-through" }, { label: "Inside glass and frames" }, { label: "Outside glass (safe reach only)" }, { label: "Sills and tracks wiped" }, { label: "Final photo and customer sign-off" }],
  "office-clean": [{ label: "Sign in with the front desk" }, { label: "Desks and shared surfaces" }, { label: "Kitchenette and restrooms" }, { label: "Floors and bins" }, { label: "Final photo and manager sign-off" }],
};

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
const DISCOUNT_REASONS = ["Returning customer", "Referred by a past customer", "Booked two services together", "Off-peak weekday slot"] as const;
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
      serviceAreaCodes: [`${c.code}01`, `${c.code}02`, `${c.code}03`], travelBufferMin: c.bufferMin,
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

  // ───────── Phase 3 reference data: service areas and checklist templates ─────────
  // Every city serves its three postcode prefixes for every service; Tanaw Bay serves Office Clean in one prefix only
  // (a service-specific row narrows the city's list for that service).
  await prisma.serviceArea.createMany({
    data: [
      ...cities.flatMap((c) => [1, 2, 3].map((k) => ({ id: uid("area", `${c.slug}-${k}`), companyId, cityId: c.id, code: `${c.code}0${k}`, label: `${c.name} district ${k}` }))),
      { id: uid("area", "tanaw-bay-office"), companyId, cityId: cities[3]!.id, serviceId: services[5]!.id, code: "9401", label: "Tanaw Bay business district (offices only)" },
    ],
  });
  await prisma.checklistTemplate.createMany({
    data: [
      ...services.flatMap((s) => CHECKLISTS[s.slug]!.map((it, i) => ({ id: uid("tpl", `${s.slug}-${i}`), companyId, serviceId: s.id, label: it.label, sort: i, required: !it.optional }))),
      { id: uid("tpl", "deep-clean-port-marisol-extra"), companyId, serviceId: services[1]!.id, cityId: cities[1]!.id, label: "Ask the guard about the weekly water shutoff", sort: 9, required: false },
    ],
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
  // Average review per crew member (the cache Phase 4 will maintain from reviews): 3.80 .. 4.99, 8 .. 47 reviews, from the index only.
  await prisma.userRatingStats.createMany({
    data: people.map((p, i) => ({ p, i })).filter(({ p }) => p.role === "STAFF" || p.role === "SUBCONTRACTOR").map(({ p, i }) => ({
      userId: p.id, companyId, ratingAvg: (380 + ((i * 37) % 120)) / 100, ratingCount: 8 + ((i * 11) % 40),
    })),
  });

  // ───────── scheduling helpers: nobody is double-booked (the database refuses it, so the seed must not try) ─────────
  const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
  /** Busy windows per person, [start, end + the city's travel buffer) in ms: the same window the database stores on the assignment. */
  const busy = new Map<string, [number, number][]>();
  const bufMs = (ci: number) => CITIES[ci]!.bufferMin * MIN;
  const isFree = (id: string, s: number, e: number, ci: number) => !(busy.get(id) ?? []).some(([bs, be]) => bs < e + bufMs(ci) && s < be);
  const reserve = (id: string, s: number, e: number, ci: number) => {
    if (!busy.has(id)) busy.set(id, []);
    busy.get(id)!.push([s, e + bufMs(ci)]);
  };
  const workDays = new Map(userRows.map((u) => [u.id as string, Object.keys((u.workingHours ?? {}) as object)]));
  const DOW = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  /** First free person from `pool` (rotating from `from`), moving the start later by whole hours when nobody is free. No PRNG. */
  function placeCrew(pool: Person[], from: number, ci: number, s0: number, durMs: number, maxShiftH: number, accept: (p: Person, start: number) => boolean = () => true) {
    for (let h = 0; h <= maxShiftH; h++) {
      const s = s0 + h * HOUR;
      for (let k = 0; k < pool.length; k++) {
        const p = pool[(from + k) % pool.length]!;
        if (accept(p, s) && isFree(p.id, s, s + durMs, ci)) return { person: p, start: s };
      }
    }
    return null;
  }

  // ───────── campaigns and daily spend (90 days) ─────────
  // Daily costs are sized so the dashboard reads believably: most ads earn back their cost, Port Marisol search only just.
  const campaigns = [
    { n: "google-search-santa-aurelia", name: "Google Search: Santa Aurelia", ch: "GOOGLE_ADS", city: 0, daily: pesos(150) },
    { n: "google-search-port-marisol", name: "Google Search: Port Marisol", ch: "GOOGLE_ADS", city: 1, daily: pesos(150) },
    { n: "google-brand", name: "Google Brand Terms", ch: "GOOGLE_ADS", city: null, daily: pesos(500) },
    { n: "meta-summer-offer", name: "Meta Summer Deep Clean Offer", ch: "META_ADS", city: null, daily: pesos(900) },
    { n: "meta-retarget", name: "Meta Retargeting", ch: "META_ADS", city: 2, daily: pesos(60) },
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
        day: new Date(storyDate(2026, 5, 1) - d * DAY), amountMinor: Math.round(c.daily * (0.7 + rnd() * 0.6)),
        impressions: clicks * int(12, 30), clicks,
      });
    }
  }
  await insert(spend, (c) => prisma.adSpend.createMany({ data: c }));

  // ───────── commission rules (effective-dated) ─────────
  await prisma.commissionRule.createMany({
    data: [
      { id: uid("rule", 1), companyId, role: "STAFF", kind: "PERCENT", rateBps: 800, effectiveFrom: at(storyDate(2025, 0, 1)), effectiveTo: at(storyDate(2026, 2, 1)) },
      { id: uid("rule", 2), companyId, role: "STAFF", kind: "PERCENT", rateBps: 1000, effectiveFrom: at(storyDate(2026, 2, 1)) },
      { id: uid("rule", 3), companyId, serviceId: services[1]!.id, role: "STAFF", kind: "PERCENT", rateBps: 1200, effectiveFrom: at(storyDate(2026, 3, 15)) },
      // The manager's second tier starts at 5,000 so that one big job reaches it.
      { id: uid("rule", 4), companyId, role: "CITY_MANAGER", kind: "TIERED", tiers: [{ fromMinor: 0, toMinor: pesos(5000), rateBps: 200 }, { fromMinor: pesos(5000), toMinor: null, rateBps: 350 }], effectiveFrom: at(storyDate(2025, 0, 1)) },
      // No SUBCONTRACTOR rule: a subcontractor earns an agreed amount per job, never commission (docs/PAYROLL.md).
    ],
  });

  // ───────── customers, addresses, leads, routing, quotes, bookings, jobs ─────────
  const L = { customers: [] as Prisma.CustomerCreateManyInput[], addresses: [] as Prisma.AddressCreateManyInput[], leads: [] as Prisma.LeadCreateManyInput[], routing: [] as Prisma.LeadRoutingDecisionCreateManyInput[], quotes: [] as Prisma.QuoteCreateManyInput[], bookings: [] as Prisma.BookingCreateManyInput[], jobs: [] as Prisma.JobCreateManyInput[], assigns: [] as Prisma.JobAssignmentCreateManyInput[], checklist: [] as Prisma.ChecklistItemCreateManyInput[], photos: [] as Prisma.JobPhotoCreateManyInput[], invoices: [] as Prisma.InvoiceCreateManyInput[], lines: [] as Prisma.InvoiceLineCreateManyInput[], payments: [] as Prisma.PaymentCreateManyInput[], events: [] as Prisma.LeadEventCreateManyInput[], notes: [] as Prisma.CustomerNoteCreateManyInput[] };
  const personById = new Map(people.map((p) => [p.id, p]));
  const NOTE_TEXTS = ["Prefers morning visits.", "Has two cats; keep doors closed.", "Pays by bank transfer; send the invoice by email.", "Gate guard must be told before arrival.", "Asked about a recurring weekly clean."];
  const customersByCity: { id: string; addressId: string; name: string }[][] = cities.map(() => []);
  const rrCounter: Record<string, number> = {};
  const jobStatusUpdates: Record<string, string[]> = { IN_PROGRESS: [], DONE: [], PAID: [], CANCELLED: [] };
  const CANCEL_REASONS = ["Customer moved to another week", "Customer is away on that day", "Customer chose another provider", "Duplicate booking"];
  const cancelInfo = new Map<string, { at: number; reason: string }>();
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
      L.addresses.push({ id: aid, companyId, cityId: city.id, customerId: cid, label: "Home", line1: `${int(1, 240)} ${pick(STREETS)}, ${pick(BARANGAYS)}`, postcode: `${city.code}0${int(1, 3)}`, ...geo(ci, `c${custN}`), contactName, accessNotes: chance(0.3) ? "Ring the gate bell; guard keeps the spare key" : null, createdAt: at(createdAt) });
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
    const quoteDiscountReason = discount > 0 ? DISCOUNT_REASONS[Number(n) % DISCOUNT_REASONS.length]! : null;
    const quoteAt = Math.min((firstContactAt ?? createdAt) + int(10, 180) * MIN, ANCHOR - 2 * MIN);
    L.quotes.push({
      id: quoteId, companyId, cityId: city.id, leadId, customerId: customer.id, currency: CURRENCY,
      status: status === "BOOKED" ? "ACCEPTED" : quoteAt + 14 * DAY < ANCHOR ? "EXPIRED" : "SENT",
      acceptedByName: status === "BOOKED" ? contactName : null, lines, subtotalMinor: subtotal, discountMinor: discount, taxMinor: tax, totalMinor: total,
      discountReason: quoteDiscountReason, addressId: customer.addressId,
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
    let startsAt = live ? ANCHOR - 40 * MIN : Math.floor((quoteAt + int(1, 9) * DAY) / DAY) * DAY + int(0, 8) * HOUR;
    const bookingId = uid("booking", n);
    const cancelled = !live && chance(0.06);
    // Who does it, and when. Nobody may hold two overlapping jobs (the database refuses it), so the lead is the first FREE person
    // of the pool (rotating by lead number); when nobody is free the start moves later by whole hours. This uses no PRNG and the
    // original random picks below are still drawn, so every other number in the seed is what it was before Phase 3.
    const crewPool = eligible(ci, si, ["STAFF"]);
    const cityStaff = people.filter((p) => p.role === "STAFF" && p.cityIdx.includes(ci));
    const leadPool = (crewPool.length ? crewPool : cityStaff).slice().sort(byId);
    const dur = service.mins * MIN;
    let lead: Person;
    if (cancelled) {
      lead = leadPool[n % leadPool.length]!; // a cancelled job holds no slot
    } else {
      const placed = placeCrew(leadPool, n, ci, startsAt, dur, live ? 0 : 36)
        ?? (live ? placeCrew(people.filter((p) => p.role === "STAFF").sort(byId), n, ci, startsAt, dur, 0) : null);
      if (!placed) throw new Error(`seed: nobody is free for the job of lead ${n}`);
      lead = placed.person;
      startsAt = placed.start;
      reserve(lead.id, startsAt, startsAt + dur, ci);
    }
    const endsAt = startsAt + dur;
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
      // Most crews start within 10 minutes; a fixed few start later than the 15 minutes "on time" allows (the PRNG is still drawn once per job).
      startedAt: finished || jStatus === "IN_PROGRESS" ? at(startsAt + int(0, 10) * MIN + (jobN % 7 === 3 && jobN % 4 !== 0 ? 16 * MIN : 0)) : null,
      completedAt: finished ? at(endsAt + int(-10, 25) * MIN) : null,
      onSiteMinutes: finished ? service.mins + int(-15, 30) : null,
      customerConfirmedAt: finished ? at(endsAt + 30 * MIN) : null,
      createdAt: at(quoteAt + HOUR), updatedAt: at(quoteAt + HOUR),
    });
    if (jStatus !== "SCHEDULED") jobStatusUpdates[jStatus]!.push(jobId);
    if (jStatus === "CANCELLED") cancelInfo.set(jobId, { at: Math.max(quoteAt + 2 * HOUR, startsAt - (1 + (jobN % 3)) * DAY), reason: CANCEL_REASONS[jobN % CANCEL_REASONS.length]! });

    // crew
    if (crewPool.length) pick(crewPool); // draw the random pick the lead used to be (keeps the stream of the earlier seed)
    L.assigns.push({ id: uid("assign", `${jobN}-0`), companyId, cityId: city.id, jobId, userId: lead.id, isLead: true });
    const subs = eligible(ci, si, ["SUBCONTRACTOR"]);
    if (subs.length && chance(0.4)) {
      const sub = pick(subs);
      if (cancelled || isFree(sub.id, startsAt, endsAt, ci)) {
        if (!cancelled) reserve(sub.id, startsAt, endsAt, ci);
        L.assigns.push({ id: uid("assign", `${jobN}-1`), companyId, cityId: city.id, jobId, userId: sub.id, isLead: false, payoutMinor: Math.round((subtotal * 0.45) / 100) * 100 });
      }
    }

    // checklist
    CHECKLISTS[service.slug]!.forEach((item, i) => {
      const done = finished || (jStatus === "IN_PROGRESS" && i < int(1, 4));
      L.checklist.push({ id: uid("check", `${jobN}-${i}`), companyId, cityId: city.id, jobId, label: item.label, sort: i, required: !item.optional, done, doneAt: done ? at(startsAt + (i + 1) * 20 * MIN) : null, doneById: done ? lead.id : null });
    });
    if (jobN % 4 === 0 && (jStatus === "IN_PROGRESS" || finished)) {
      // photo metadata only (no bytes): before when the crew started, after when they finished
      const shots: { kind: "BEFORE" | "AFTER"; when: number }[] = [{ kind: "BEFORE", when: startsAt + 8 * MIN }];
      if (finished) shots.push({ kind: "AFTER", when: endsAt - 6 * MIN });
      for (const { kind, when } of shots) {
        const photoId = uid("photo", `${jobN}-${kind}`);
        L.photos.push({ id: photoId, companyId, cityId: city.id, jobId, uploadedById: lead.id, kind, status: "READY", storageKey: `jobs/${companyId}/${jobId}/${photoId}.jpg`, mimeType: "image/jpeg", sizeBytes: 180_000 + ((jobN * 7919) % 900_000), takenAt: at(when), readyAt: at(when + MIN), createdAt: at(when) });
      }
    }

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
        // No `number`: the database assigns INV-000123 per company in insert order (invoices_assign_number), so the series has no holes.
        id: invoiceId, companyId, cityId: city.id, jobId, customerId: customer.id, quoteId, currency: CURRENCY,
        status: invStatus, subtotalMinor: subtotal, discountMinor: discount, discountReason: quoteDiscountReason, vatRateBps: VAT_RATE_BPS, taxMinor: tax, totalMinor: total, paidMinor,
        issuedAt: at(issuedAt), dueAt: at(issuedAt + 14 * DAY), paidAt: paid ? at(Math.min(issuedAt + int(1, 6) * DAY, ANCHOR)) : null, createdAt: at(issuedAt), updatedAt: at(issuedAt),
      });
      lines.forEach((l, i) => L.lines.push({ id: uid("line", `${invN}-${i}`), companyId, cityId: city.id, invoiceId, priceItemId: l.priceItemId, description: l.description, quantity: 1, unitPriceMinor: l.unitPriceMinor, lineTotalMinor: l.totalMinor, sort: i }));
      // Discount is a separate column (total = subtotal + tax - discount); lines stay gross.
      if (paidMinor > 0) {
        payN++;
        const method = pick(["CARD", "CARD", "CARD", "BANK_TRANSFER"] as const);
        // Phase 4b shape: a card payment carries its Checkout Session (cs_) and PaymentIntent (pi_) ids; a bank transfer carries a receipt number
        // in `reference` and never a provider id. Fictional, deterministic ids (the prefix is all the CHECKs look at).
        L.payments.push({
          id: uid("payment", payN), companyId, cityId: city.id, invoiceId, status: "SUCCEEDED", method,
          amountMinor: paidMinor, ...(method === "CARD" ? { providerRef: `cs_demo_${payN}`, providerIntentRef: `pi_demo_${payN}` } : { reference: `BT-DEMO-${payN}` }),
          providerEventId: `evt_demo_${payN}`, paidAt: at(Math.min(issuedAt + int(1, 6) * DAY, ANCHOR)), createdAt: at(issuedAt), updatedAt: at(issuedAt),
        });
      } else if (chance(0.08)) {
        payN++;
        L.payments.push({ id: uid("payment", payN), companyId, cityId: city.id, invoiceId, status: "FAILED", method: "CARD", amountMinor: total, providerRef: `cs_demo_${payN}`, failureCode: "expired", providerEventId: `evt_demo_${payN}`, createdAt: at(issuedAt + DAY), updatedAt: at(issuedAt + DAY) });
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
  // Every candidate carries the full RoutingCandidate shape of packages/shared (openLeads = the person's open leads now).
  const loadNow = new Map<string, number>();
  for (const l of L.leads) if (l.assigneeId && ["NEW", "ASSIGNED", "CONTACTED", "QUOTED"].includes(l.status as string)) loadNow.set(l.assigneeId as string, (loadNow.get(l.assigneeId as string) ?? 0) + 1);
  for (const r of L.routing) r.candidates = (r.candidates as Cand[]).map((c) => ({ ...c, openLeads: loadNow.get(c.userId) ?? 0 }));
  await insert(L.routing, (c) => prisma.leadRoutingDecision.createMany({ data: c }));
  await insert(L.quotes, (c) => prisma.quote.createMany({ data: c }));
  await insert(L.bookings, (c) => prisma.booking.createMany({ data: c }));
  await insert(L.jobs, (c) => prisma.job.createMany({ data: c }));
  // Cancelled jobs are cancelled BEFORE their crew is attached: a cancelled job holds no slot, so it cannot collide with a live one.
  for (const [id, c] of cancelInfo) {
    await prisma.$executeRaw`UPDATE "jobs" SET "status" = 'CANCELLED', "cancelledAt" = ${at(c.at)}::timestamptz, "cancelReason" = ${c.reason} WHERE "id" = ${id}::uuid`;
  }
  await insert(L.assigns, (c) => prisma.jobAssignment.createMany({ data: c }));
  await insert(L.checklist, (c) => prisma.checklistItem.createMany({ data: c }));
  await insert(L.photos, (c) => prisma.jobPhoto.createMany({ data: c }));
  // Phase 4 demo story (no PRNG: the bulk invoices above are untouched, three DONE jobs are reshaped by a fixed rule). The newest DONE
  // jobs with an unpaid SENT invoice become: (1) a job with NO invoice yet ("generate the invoice" step), (2) a DRAFT invoice, (3) a
  // PART_PAID invoice carrying a 30% DEPOSIT taken when its quote was accepted. All totals still come from computeTotals (bpsOfMinor for the deposit).
  {
    const doneIds = new Set(jobStatusUpdates.DONE!);
    const jobEnd = new Map(L.jobs.map((j) => [j.id as string, (j.completedAt as Date | null)?.getTime() ?? 0]));
    const unpaidSent = L.invoices
      .filter((i) => doneIds.has(i.jobId as string) && i.status === "SENT" && !L.payments.some((p) => p.invoiceId === i.id && p.status === "SUCCEEDED"))
      .sort((a, b) => (jobEnd.get(b.jobId as string)! - jobEnd.get(a.jobId as string)!) || String(a.id).localeCompare(String(b.id)));
    if (unpaidSent.length < 3) throw new Error("seed: not enough finished unpaid jobs for the invoice demo story");
    const [noInvoice, draft, deposit] = unpaidSent as [typeof unpaidSent[number], typeof unpaidSent[number], typeof unpaidSent[number]];
    const dropPayments = (invoiceId: string) => { L.payments = L.payments.filter((p) => p.invoiceId !== invoiceId); };
    // (1) no invoice yet
    L.invoices = L.invoices.filter((i) => i.id !== noInvoice.id);
    L.lines = L.lines.filter((l) => l.invoiceId !== noInvoice.id);
    dropPayments(noInvoice.id as string);
    // (2) a DRAFT: not sent, no dates, nothing paid
    dropPayments(draft.id as string);
    Object.assign(draft, { status: "DRAFT", issuedAt: null, dueAt: null, paidAt: null, paidMinor: 0 });
    // (3) deposit of 30% taken at quote acceptance, carried onto this invoice; the invoice is PART_PAID
    dropPayments(deposit.id as string);
    const depositMinor = bpsOfMinor(deposit.totalMinor as number, 3000);
    const quote = L.quotes.find((q) => q.id === deposit.quoteId)!;
    payN++;
    L.payments.push({
      id: uid("payment", payN), companyId, cityId: deposit.cityId as string, invoiceId: deposit.id as string, quoteId: deposit.quoteId as string, kind: "DEPOSIT",
      status: "SUCCEEDED", method: "BANK_TRANSFER", amountMinor: depositMinor, reference: `BT-DEMO-${payN}`, providerEventId: `evt_demo_${payN}`,
      paidAt: at((quote.acceptedAt as Date).getTime() + HOUR), createdAt: at((quote.acceptedAt as Date).getTime() + HOUR), updatedAt: at((quote.acceptedAt as Date).getTime() + HOUR),
    });
    Object.assign(deposit, { status: "PART_PAID", paidMinor: depositMinor });
  }
  // Invoices, lines and payments go in ONE transaction: the database proves at COMMIT that every subtotal equals the sum of its lines and
  // every paidMinor equals its payments (deferred constraint triggers), which is false between the three statements.
  // The lines of an issued invoice are frozen, so each invoice is created as a DRAFT (dates and paid amount already set), gets its lines
  // and payments, and only then moves to its real status: the same order the API uses (create DRAFT, then send).
  const finalState = L.invoices.filter((i) => i.status !== "DRAFT").map((i) => ({ id: i.id as string, status: i.status as string, paidAt: (i.paidAt as Date | null) ?? null }));
  await prisma.$transaction(
    async (tx) => {
      for (const c of chunks(L.invoices.map((i) => ({ ...i, status: "DRAFT" as const, paidAt: null })))) await tx.invoice.createMany({ data: c });
      for (const c of chunks(L.lines)) await tx.invoiceLine.createMany({ data: c });
      for (const c of chunks(L.payments)) await tx.payment.createMany({ data: c });
      await tx.$executeRaw`UPDATE "invoices" i SET "status" = v."status"::"InvoiceStatus", "paidAt" = v."paidAt"
        FROM unnest(${finalState.map((f) => f.id)}::uuid[], ${finalState.map((f) => f.status)}::text[], ${finalState.map((f) => f.paidAt)}::timestamptz[]) AS v("id", "status", "paidAt")
        WHERE i."id" = v."id"`;
    },
    { timeout: 120_000, maxWait: 30_000 },
  );
  // Apply real job statuses last, one legal step at a time (SCHEDULED -> IN_PROGRESS -> DONE -> PAID; the state machine refuses to
  // skip) and after the children exist (the DONE and PAID guards read the checklist and the payments). The times were seeded with
  // the job; the status history rows take their time from them (PAID from updatedAt, so it is set to the invoice's paid time).
  const started = [...jobStatusUpdates.IN_PROGRESS!, ...jobStatusUpdates.DONE!, ...jobStatusUpdates.PAID!];
  if (started.length) await prisma.job.updateMany({ where: { id: { in: started } }, data: { status: "IN_PROGRESS" } });
  const finishedIds = [...jobStatusUpdates.DONE!, ...jobStatusUpdates.PAID!];
  if (finishedIds.length) await prisma.job.updateMany({ where: { id: { in: finishedIds } }, data: { status: "DONE" } });
  if (jobStatusUpdates.PAID!.length) {
    const paidAt = new Map(L.invoices.map((i) => [i.jobId as string, (i.paidAt as Date | null)?.getTime() ?? ANCHOR]));
    const ids = jobStatusUpdates.PAID!;
    await prisma.$executeRaw`UPDATE "jobs" j SET "status" = 'PAID', "updatedAt" = v."at"
      FROM unnest(${ids}::uuid[], ${ids.map((id) => at(paidAt.get(id) ?? ANCHOR))}::timestamptz[]) AS v("id", "at") WHERE j."id" = v."id"`;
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
    line1: `${10 + n} ${STREETS[n % STREETS.length]}, ${BARANGAYS[n % BARANGAYS.length]}`, postcode: `${CITIES[ci]!.code}01`, ...geo(ci, `story-${n}`), contactName: name, createdAt,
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
      subject: "Lead moved to you: Nena Tolentino", body: `${mgr.name} moved Nena Tolentino to you. Please follow up.`,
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

  // ───────── Phase 3 demo story (fixed ids, no PRNG): a working week in Santa Aurelia ─────────
  // Quotes in every state; bookings and jobs across the week of Mon 1 June (08:00 Manila = 00:00 UTC); photos on the finished jobs;
  // ONE deliberate conflict (an accepted quote whose booking, Wed 10:00-12:00, collides with a crew member's Wed 09:00-11:00 job:
  // drag it onto that person and the database says double booked, drag it onto the free person and it works); ONE audited manager
  // override (Thu, the same crew member holds an overlapping job, with a reason); time off in every state; an extra Saturday
  // availability window. Everyone placed here is free in the bulk data (placeCrew), so nothing violates the double-booking guard.
  {
    const ci = 0, city = cities[ci]!, mgr = mgrOf(ci);
    const D = (day: number, hours = 0) => storyDate(2026, 5, 1 + day) + Math.round(hours * HOUR); // day 0 = the anchor Monday 00:00 UTC
    const svc = (slug: string) => services.findIndex((x) => x.slug === slug);
    const staff0 = people.filter((p) => p.role === "STAFF" && p.cityIdx.includes(ci)).sort(byId);
    const subs0 = people.filter((p) => p.role === "SUBCONTRACTOR" && p.cityIdx.includes(ci)).sort(byId);
    const worksOn = (p: Person, ms: number) => (workDays.get(p.id) ?? []).includes(DOW[new Date(ms + 8 * HOUR).getUTCDay()]!);
    const poolFor = (si: number) => {
      const e = eligible(ci, si, ["STAFF"]).sort(byId);
      return e.length ? e : staff0;
    };

    const NAMES = ["Lorna Evangelista", "Teodoro Salvador", "Marites Quiambao", "Gerry Dimaculangan", "Pia Katigbak", "Arnel Hilario", "Cecile Ocampo", "Bong Fajardo"];
    const custs = NAMES.map((name, k) => {
      const [f = "x", l = "y"] = name.toLowerCase().split(" ");
      return { id: uid("customer", `p3-${k}`), addressId: uid("address", `p3-${k}`), name, email: `${f}.${l}.p3${k}@example.test`, phone: `+63 900 004 ${String(k + 1).padStart(4, "0")}` };
    });
    await prisma.customer.createMany({ data: custs.map((c) => ({ id: c.id, companyId, cityId: city.id, name: c.name, phone: c.phone, phoneNorm: c.phone.replace(/\s/g, ""), email: c.email, emailNorm: c.email, tags: [], createdAt: at(ANCHOR - 20 * DAY) })) });
    await prisma.address.createMany({
      data: custs.map((c, k) => ({
        id: c.addressId, companyId, cityId: city.id, customerId: c.id, label: "Home", line1: `${20 + k} ${STREETS[k % STREETS.length]}, ${BARANGAYS[k % BARANGAYS.length]}`,
        postcode: `${CITIES[ci].code}0${(k % 3) + 1}`, ...geo(ci, `p3-${k}`), contactName: c.name, createdAt: at(ANCHOR - 20 * DAY),
      })),
    });

    /** A quote from the price list (medium size). Prices come from computeTotals, as everywhere else. */
    const mkQuote = async (key: string, custIdx: number, si: number, status: "DRAFT" | "SENT" | "ACCEPTED" | "DECLINED" | "EXPIRED", t: { sentAt?: number; validUntil?: number; acceptedAt?: number; declinedAt?: number; declineReason?: string }) => {
      const base = prices.filter((p) => p.serviceId === services[si]!.id && p.kind === "BASE")[1]!;
      const tot = computeTotals({ lines: [{ quantity: 1, unitPriceMinor: base.unit }], discountMinor: 0, vatRateBps: VAT_RATE_BPS });
      const id = uid("quote", `p3-${key}`);
      const created = t.sentAt ?? ANCHOR - 6 * HOUR;
      await prisma.quote.create({
        data: {
          id, companyId, cityId: city.id, customerId: custs[custIdx]!.id, currency: CURRENCY, status,
          lines: [{ priceItemId: base.id, description: base.name, qty: 1, unitPriceMinor: base.unit, totalMinor: base.unit }],
          subtotalMinor: tot.subtotalMinor, discountMinor: tot.discountMinor, taxMinor: tot.taxMinor, totalMinor: tot.totalMinor, publicToken: quoteToken(`p3-${key}`),
          sentAt: t.sentAt ? at(t.sentAt) : null, validUntil: t.validUntil ? at(t.validUntil) : null,
          acceptedAt: t.acceptedAt ? at(t.acceptedAt) : null, acceptedByName: t.acceptedAt ? custs[custIdx]!.name : null,
          declinedAt: t.declinedAt ? at(t.declinedAt) : null, declineReason: t.declineReason ?? null, createdAt: at(created), updatedAt: at(created),
        },
      });
      return id;
    };
    // Quotes in every state (none of these has a booking except the accepted ones below).
    await mkQuote("draft", 6, svc("regular-clean"), "DRAFT", {});
    await mkQuote("sent", 7, svc("deep-clean"), "SENT", { sentAt: ANCHOR - 5 * HOUR, validUntil: ANCHOR + 9 * DAY });
    await mkQuote("expired", 5, svc("carpet-care"), "EXPIRED", { sentAt: ANCHOR - 21 * DAY, validUntil: ANCHOR - 7 * DAY });
    await mkQuote("declined", 4, svc("deep-clean"), "DECLINED", { sentAt: ANCHOR - 4 * DAY, validUntil: ANCHOR + 10 * DAY, declinedAt: ANCHOR - 3 * DAY, declineReason: "Found a cheaper provider" });

    // Bookings and jobs. Each has its own ACCEPTED quote; the checklist is copied from the service template.
    type Plan = { key: string; cust: number; slug: string; day: number; hour: number; status: "SCHEDULED" | "DONE"; photos?: boolean; crew?: "sub"; sameAs?: string; extraWindow?: boolean };
    const jobsMade = new Map<string, { jobId: string; userId: string; start: number; end: number; slot: [number, number] }>();
    const mkJob = async (pl: Plan, start: number) => {
      const si = svc(pl.slug), service = services[si]!, dur = service.mins * MIN;
      const end = start + dur;
      const quoteId = await mkQuote(`job-${pl.key}`, pl.cust, si, "ACCEPTED", { sentAt: start - 6 * DAY, validUntil: start + 8 * DAY, acceptedAt: start - 4 * DAY });
      const bookingId = uid("booking", `p3-${pl.key}`), jobId = uid("job", `p3-${pl.key}`);
      await prisma.booking.create({ data: { id: bookingId, companyId, cityId: city.id, quoteId, customerId: custs[pl.cust]!.id, addressId: custs[pl.cust]!.addressId, status: "CONFIRMED", startsAt: at(start), endsAt: at(end), createdAt: at(start - 4 * DAY), updatedAt: at(start - 4 * DAY) } });
      const done = pl.status === "DONE";
      await prisma.job.create({
        data: {
          id: jobId, companyId, cityId: city.id, serviceId: service.id, customerId: custs[pl.cust]!.id, addressId: custs[pl.cust]!.addressId, bookingId,
          scheduledStart: at(start), scheduledEnd: at(end), startedAt: done ? at(start + 4 * MIN) : null, completedAt: done ? at(end + 7 * MIN) : null,
          onSiteMinutes: done ? service.mins + 3 : null, customerConfirmedAt: done ? at(end + 20 * MIN) : null, createdAt: at(start - 4 * DAY), updatedAt: at(start - 4 * DAY),
        },
      });
      return { jobId, service, start, end, dur, done, si };
    };
    const crewUp = async (j: Awaited<ReturnType<typeof mkJob>>, plKey: string, p: Person, isLead: boolean, payoutMinor?: number) => {
      await prisma.jobAssignment.create({ data: { id: uid("assign", `p3-${plKey}-${p.id.slice(0, 4)}`), companyId, cityId: city.id, jobId: j.jobId, userId: p.id, isLead, payoutMinor: payoutMinor ?? null } });
      reserve(p.id, j.start, j.end, ci);
    };
    const finishUp = async (j: Awaited<ReturnType<typeof mkJob>>, plKey: string, lead: Person, photos: boolean) => {
      await prisma.checklistItem.createMany({
        data: CHECKLISTS[j.service.slug]!.map((it, i) => ({ id: uid("check", `p3-${plKey}-${i}`), companyId, cityId: city.id, jobId: j.jobId, label: it.label, sort: i, required: !it.optional, done: j.done, doneAt: j.done ? at(j.start + (i + 1) * 20 * MIN) : null, doneById: j.done ? lead.id : null })),
      });
      if (photos) {
        await prisma.jobPhoto.createMany({
          data: (["BEFORE", "AFTER"] as const).flatMap((kind) => [0, 1].map((k) => {
            const id = uid("photo", `p3-${plKey}-${kind}-${k}`), when = kind === "BEFORE" ? j.start + (8 + k) * MIN : j.end - (6 - k) * MIN;
            return { id, companyId, cityId: city.id, jobId: j.jobId, uploadedById: lead.id, kind, status: "READY" as const, storageKey: `jobs/${companyId}/${j.jobId}/${id}.jpg`, mimeType: "image/jpeg", sizeBytes: 210_000 + k * 37_000, takenAt: at(when), readyAt: at(when + MIN), createdAt: at(when) };
          })),
        });
      }
      if (j.done) {
        await prisma.job.update({ where: { id: j.jobId }, data: { status: "IN_PROGRESS" } });
        await prisma.job.update({ where: { id: j.jobId }, data: { status: "DONE" } });
      }
    };

    const plans: Plan[] = [
      { key: "mon-regular", cust: 0, slug: "regular-clean", day: 0, hour: 0, status: "DONE", photos: true },
      { key: "mon-deep", cust: 1, slug: "deep-clean", day: 0, hour: 0, status: "DONE", photos: true },
      { key: "tue-regular", cust: 2, slug: "regular-clean", day: 1, hour: 0, status: "SCHEDULED" },
      { key: "tue-deep", cust: 3, slug: "deep-clean", day: 1, hour: 0, status: "SCHEDULED" },
      { key: "wed-conflict", cust: 4, slug: "regular-clean", day: 2, hour: 1, status: "SCHEDULED" },
      { key: "thu-a", cust: 5, slug: "carpet-care", day: 3, hour: 1, status: "SCHEDULED" },
      { key: "fri-eot", cust: 6, slug: "end-of-tenancy", day: 4, hour: 0, status: "SCHEDULED", crew: "sub" },
      { key: "sat-office", cust: 7, slug: "office-clean", day: 5, hour: 1, status: "SCHEDULED", extraWindow: true },
    ];
    const crewOf = new Map<string, Person>();
    for (const [i, pl] of plans.entries()) {
      // the wanted start; when the bulk data already keeps everyone busy then, the start moves later by whole hours (max 4)
      const si = svc(pl.slug), dur = services[si]!.mins * MIN, want = D(pl.day, pl.hour);
      let placed: { person: Person; start: number } | null;
      if (pl.crew === "sub") {
        const subPool = eligible(ci, si, ["SUBCONTRACTOR"]).sort(byId);
        placed = placeCrew(subPool.length ? subPool : subs0, i, ci, want, dur, 4, (p, s) => worksOn(p, s));
      } else if (pl.extraWindow) {
        // someone who does NOT work Saturdays: the availability window below is what makes this job legal
        placed = placeCrew(poolFor(si), i, ci, want, dur, 4, (p, s) => !worksOn(p, s)) ?? placeCrew(staff0, i, ci, want, dur, 4);
      } else {
        placed = placeCrew(poolFor(si), i, ci, want, dur, 4, (p, s) => worksOn(p, s));
      }
      if (!placed) throw new Error(`seed: Phase 3 story: nobody is free for ${pl.key}`);
      const lead = placed.person;
      const j = await mkJob(pl, placed.start);
      crewOf.set(pl.key, lead);
      await crewUp(j, pl.key, lead, true, lead.role === "SUBCONTRACTOR" ? pesos(3800) : undefined);
      await finishUp(j, pl.key, lead, !!pl.photos);
      jobsMade.set(pl.key, { jobId: j.jobId, userId: lead.id, start: j.start, end: j.end, slot: [j.start, j.end + bufMs(ci)] });
      if (pl.extraWindow) {
        await prisma.availabilityWindow.create({ data: { id: uid("avail", "p3-sat"), companyId, userId: lead.id, startsAt: at(D(5, 0)), endsAt: at(D(5, 5)), note: "Extra Saturday shift for the office clean", createdById: mgr.id, createdAt: at(ANCHOR - 2 * DAY) } });
      }
    }

    // THE OVERRIDE (Thursday): the carpet job (09:00-11:00) is held by `u`. A window clean (10:30-12:00) is added to the same person
    // on purpose. The manager's reason is recorded first (override row + audit row); the assignment then goes through.
    {
      const u = crewOf.get("thu-a")!, a = jobsMade.get("thu-a")!;
      const w = await mkJob({ key: "thu-b-override", cust: 0, slug: "window-clean", day: 3, hour: 0, status: "SCHEDULED" }, a.start + 90 * MIN);
      const slot: [number, number] = [w.start, w.end + bufMs(ci)];
      await prisma.scheduleOverride.create({
        data: {
          id: uid("override", "p3-thu"), companyId, cityId: city.id, jobId: w.jobId, userId: u.id, actorId: mgr.id,
          reason: `Customer asked for the windows at the same time as the carpet job; ${u.name} starts the carpet first and a second crew member joins`,
          slotStart: at(slot[0]), slotEnd: at(slot[1]), createdAt: at(ANCHOR - 5 * HOUR),
          conflicts: [{ kind: "DOUBLE_BOOKED", refId: a.jobId, startsAt: at(a.slot[0]).toISOString(), endsAt: at(a.slot[1]).toISOString() }],
        },
      });
      await crewUp(w, "thu-b-override", u, true);
      await finishUp(w, "thu-b-override", u, false);
    }

    // THE CONFLICT (Wednesday): this accepted quote is waiting for a crew. Its booking (10:00-12:00) overlaps `s`'s 09:00-11:00 job.
    {
      const w = jobsMade.get("wed-conflict")!;
      const quoteId = await mkQuote("pending-booking", 3, svc("regular-clean"), "ACCEPTED", { sentAt: ANCHOR - 20 * HOUR, validUntil: ANCHOR + 13 * DAY, acceptedAt: ANCHOR - 3 * HOUR });
      await prisma.booking.create({ data: { id: uid("booking", "p3-pending"), companyId, cityId: city.id, quoteId, customerId: custs[3]!.id, addressId: custs[3]!.addressId, status: "PENDING", startsAt: at(w.start + HOUR), endsAt: at(w.start + 3 * HOUR), createdAt: at(ANCHOR - 3 * HOUR), updatedAt: at(ANCHOR - 3 * HOUR) } });
    }

    // Time off in every state. Approved rows go to people with no job in that window (checked), so a seeded job is never "under" an absence.
    const toff = async (key: string, p: Person, kind: "VACATION" | "SICK" | "PERSONAL" | "OTHER", status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED", s: number, e: number, note: string) =>
      prisma.timeOff.create({
        data: {
          id: uid("timeoff", `p3-${key}`), companyId, userId: p.id, kind, status, startsAt: at(s), endsAt: at(e), note,
          decidedById: status === "APPROVED" || status === "REJECTED" ? mgr.id : null, decidedAt: status === "APPROVED" || status === "REJECTED" ? at(ANCHOR - 2 * DAY) : null,
          createdAt: at(ANCHOR - 4 * DAY), updatedAt: at(ANCHOR - 2 * DAY),
        },
      });
    const freeStaff = (s: number, e: number) => staff0.filter((p) => isFree(p.id, s, e, ci)).sort(byId);
    const away = freeStaff(D(4), D(5, 10))[0], sick = freeStaff(D(0), D(0, 9))[0], pend = freeStaff(D(7), D(8, 10))[0];
    if (away) await toff("vacation", away, "VACATION", "APPROVED", D(4), D(5, 10), "Family trip");
    if (sick) await toff("sick", sick, "SICK", "APPROVED", D(0), D(0, 9), "Sick day");
    if (pend) await toff("pending", pend, "PERSONAL", "PENDING", D(7), D(8, 10), "Passport appointment");
    await toff("rejected", staff0[staff0.length - 1]!, "VACATION", "REJECTED", D(9), D(12, 10), "Peak week: please pick another date");
    await toff("cancelled", staff0[0]!, "OTHER", "CANCELLED", D(14), D(14, 10), "No longer needed");
  }

  await seedPayroll(prisma, companyId, people[0]!.id, cities.map((c) => c.id), ANCHOR);

  // Prisma stamps defaulted createdAt / @updatedAt with the real clock; pin them so the seed is byte-for-byte repeatable.
  const base = at(ANCHOR - 120 * DAY);
  for (const t of ["companies", "cities", "services", "price_items", "users", "campaigns", "ad_spends", "commission_rules", "job_assignments", "service_areas", "checklist_templates"]) {
    await prisma.$executeRawUnsafe(`UPDATE "${t}" SET "createdAt" = $1 WHERE "createdAt" > now() - interval '1 day'`, base);
  }
  for (const t of ["companies", "cities", "services", "price_items", "users", "campaigns", "customers", "addresses", "leads", "quotes", "bookings", "jobs", "invoices", "payments", "service_areas", "checklist_templates"]) {
    await prisma.$executeRawUnsafe(`UPDATE "${t}" SET "updatedAt" = "createdAt"`);
  }
  await prisma.$executeRawUnsafe(`UPDATE "user_rating_stats" SET "updatedAt" = $1`, base);

  // ───────── audit log samples ─────────
  const admin = people[0]!;
  await prisma.auditLog.createMany({
    data: [
      { id: uid("audit", 1), companyId, actorId: admin.id, action: "LOGIN", entity: "user", entityId: admin.id, createdAt: at(ANCHOR - 2 * HOUR) },
      { id: uid("audit", 2), companyId, actorId: admin.id, action: "CREATE", entity: "commission_rule", entityId: uid("rule", 3), after: { rateBps: 1200 }, createdAt: at(storyDate(2026, 3, 10)) },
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
      `(+ Phase 2 story: 4 routed leads, 1 returning customer matched by phone, 1 merged duplicate pair, ${storyMessages.length} sent messages; Phase 3 story: quotes in every state, a Mon-Sat booking week with a seeded conflict and one audited override, time off in every state, photos, service areas and checklist templates)`,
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
