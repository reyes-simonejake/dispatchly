/**
 * Fictional fixtures for the mock API. Every name, city and company here is invented.
 * Deliberately independent of prisma/seed (owned by the db role).
 *
 * Generated from a fixed PRNG seed so the data is messy (uneven names, missing emails,
 * odd amounts, gaps) but stable between reloads. Times are relative to the seed moment,
 * so "today" always has jobs and the last 60 days give real period-over-period deltas.
 */
import { computeInvoiceTotals, type InvoiceDetail, isInvoiceOverdue, type InvoicePaymentInput, type PaymentFailureCode, type PaymentAnomaly, type Refund, type RoutingDecision } from "@dispatchly/shared";
import type {
  City,
  CompanySettings,
  Customer,
  Job,
  Lead,
  Persona,
  Service,
  StaffMember,
} from "@/api/types";

export interface CampaignSpend {
  channel: Lead["source"]["channel"];
  campaign: string;
  /** Spend over the last 30 days, minor units. */
  spendMinor: number;
}

/** What the payments table holds beyond the contract's `Payment`, plus refunds, flags and used idempotency keys. */
export interface MockPayments {
  meta: Record<string, { url?: string; expiresAt?: string; failureCode?: PaymentFailureCode }>;
  refunds: Refund[];
  anomalies: PaymentAnomaly[];
  keys: Record<string, { what: string; resultId: string }>;
}

export interface MockDb {
  seededOn: string;
  /** Which dev data set this copy was built from; see mocks/db.ts. */
  mode?: "normal" | "empty" | "hostile";
  settings: CompanySettings;
  cities: City[];
  services: Service[];
  staff: StaffMember[];
  personas: Persona[];
  leads: Lead[];
  customers: Customer[];
  /** Routing log per inquiry id, written when something moves; seeded ones are described on the fly. */
  routing?: Record<string, RoutingDecision[]>;
  jobs: Job[];
  invoices: InvoiceDetail[];
  /** The Phase 4b side of payments, filled by mocks/phase4b.ts the first time it is needed. */
  payments?: MockPayments;
  campaigns: CampaignSpend[];
  /** Ids of notifications the user has read. Notifications themselves are derived. */
  readNotifications: string[];
}

const cities: City[] = [
  { id: "city-santa-aurelia", name: "Santa Aurelia" },
  { id: "city-port-marisol", name: "Port Marisol" },
  { id: "city-tanaw-bay", name: "Tanaw Bay" },
  { id: "city-san-isidoro", name: "San Isidoro" },
];

const services: Service[] = [
  { id: "svc-regular", name: "Regular clean" },
  { id: "svc-deep", name: "Deep clean" },
  { id: "svc-tenancy", name: "End of tenancy" },
  { id: "svc-office", name: "Office clean" },
  { id: "svc-carpet", name: "Carpet care" },
  { id: "svc-window", name: "Window clean" },
];

/**
 * Price range per service before VAT, in centavos (Philippine cleaning prices).
 * Each job lands somewhere in its range, on an uneven amount.
 */
const PRICE_RANGE: Record<string, [number, number]> = {
  "svc-regular": [120_000, 250_000], // ₱1,200 – ₱2,500
  "svc-deep": [350_000, 700_000], // ₱3,500 – ₱7,000
  "svc-tenancy": [600_000, 1_200_000], // ₱6,000 – ₱12,000
  "svc-office": [400_000, 1_500_000], // ₱4,000 – ₱15,000
  "svc-carpet": [180_000, 450_000], // ₱1,800 – ₱4,500
  "svc-window": [100_000, 300_000], // ₱1,000 – ₱3,000
};
const DURATION_H: Record<string, number> = {
  "svc-regular": 2,
  "svc-deep": 4,
  "svc-tenancy": 5,
  "svc-office": 3,
  "svc-carpet": 2,
  "svc-window": 1.5,
};

const staff: StaffMember[] = [
  { id: "usr-dana", name: "Liza Mendoza", kind: "CITY_MANAGER", cityId: "city-santa-aurelia", serviceIds: [], active: true, phone: "+63 917 114 0114", weeklyHours: 0 },
  { id: "usr-theo", name: "Joel Aquino", kind: "CITY_MANAGER", cityId: "city-port-marisol", serviceIds: [], active: true, phone: "+63 917 238 0238", weeklyHours: 0 },
  { id: "usr-saoirse", name: "Cecilia Ocampo", kind: "CITY_MANAGER", cityId: "city-tanaw-bay", serviceIds: [], active: true, phone: "+63 917 417 0417", weeklyHours: 0 },
  { id: "usr-rosa", name: "Bea Santillan", kind: "STAFF", cityId: "city-santa-aurelia", serviceIds: ["svc-regular", "svc-deep"], active: true, phone: "+63 917 162 0162", weeklyHours: 37.5 },
  { id: "usr-jonah", name: "Jomar Dizon", kind: "STAFF", cityId: "city-santa-aurelia", serviceIds: ["svc-regular", "svc-office"], active: true, phone: "+63 917 309 0309", weeklyHours: 30 },
  { id: "usr-priya", name: "Aira Panganiban", kind: "STAFF", cityId: "city-santa-aurelia", serviceIds: ["svc-deep", "svc-window"], active: true, phone: "+63 917 771 0771", weeklyHours: 22.5 },
  { id: "usr-ines", name: "Ines Castillo", kind: "STAFF", cityId: "city-port-marisol", serviceIds: ["svc-deep", "svc-tenancy"], active: true, phone: "+63 917 253 0253", weeklyHours: 37.5 },
  { id: "usr-tomasz", name: "Rey Manalang", kind: "STAFF", cityId: "city-port-marisol", serviceIds: ["svc-regular", "svc-carpet"], active: true, phone: "+63 917 588 0588", weeklyHours: 37.5 },
  { id: "usr-kofi", name: "Kiko Abad", kind: "STAFF", cityId: "city-tanaw-bay", serviceIds: ["svc-regular", "svc-window"], active: true, phone: "+63 917 446 0446", weeklyHours: 37.5 },
  { id: "usr-lena", name: "Lyn Tolentino", kind: "STAFF", cityId: "city-tanaw-bay", serviceIds: ["svc-deep", "svc-office"], active: true, phone: "+63 917 692 0692", weeklyHours: 30 },
  { id: "usr-mira", name: "Mira Evangelista", kind: "STAFF", cityId: "city-san-isidoro", serviceIds: ["svc-office"], active: false, phone: "+63 917 735 0735", weeklyHours: 37.5 },
  { id: "usr-aled", name: "Arnel Pascual", kind: "STAFF", cityId: "city-san-isidoro", serviceIds: ["svc-regular", "svc-deep", "svc-window"], active: true, phone: "+63 917 820 0820", weeklyHours: 37.5 },
  { id: "usr-fernhollow", name: "Silangan Crew", kind: "SUBCONTRACTOR", cityId: "city-santa-aurelia", serviceIds: ["svc-tenancy", "svc-carpet"], active: true, phone: "+63 917 903 0903", weeklyHours: 30 },
  { id: "usr-larch", name: "Mabuhay Cleaners", kind: "SUBCONTRACTOR", cityId: "city-port-marisol", serviceIds: ["svc-carpet", "svc-window", "svc-office"], active: true, phone: "+63 917 957 0957", weeklyHours: 30 },
  { id: "usr-saltmarsh", name: "Dalisay at Anak Cleaning Co-operative", kind: "SUBCONTRACTOR", cityId: "city-san-isidoro", serviceIds: ["svc-tenancy", "svc-office"], active: true, phone: "+63 917 981 0981", weeklyHours: 24 },
];

const personas: Persona[] = [
  { id: "usr-morgan", name: "Ramil Bautista", role: "ADMIN", cityId: null, title: "Owner, all cities" },
  { id: "usr-dana", name: "Liza Mendoza", role: "CITY_MANAGER", cityId: "city-santa-aurelia", title: "City manager, Santa Aurelia" },
  { id: "usr-theo", name: "Joel Aquino", role: "CITY_MANAGER", cityId: "city-port-marisol", title: "City manager, Port Marisol" },
  { id: "usr-rosa", name: "Bea Santillan", role: "STAFF", cityId: "city-santa-aurelia", title: "Cleaner, Santa Aurelia" },
  { id: "usr-fernhollow", name: "Silangan Crew", role: "SUBCONTRACTOR", cityId: "city-santa-aurelia", title: "Partner team, Santa Aurelia" },
];

export const FIRST = [
  "Maricel", "Jun", "Cristina", "Paolo", "Angelica", "Rodel", "Marites", "Dennis", "Joanna", "Ramon", "Grace", "Ernesto",
  "Katrina", "Noel", "Lourdes", "Vincent", "Beth", "Arvin", "Jasmine", "Teresita", "Miguel", "Corazon", "Gerald",
  "Rhea", "Alfredo", "Mylene", "Carlo", "Jocelyn", "Raymund", "Divina", "Kenneth", "Imelda", "Jericho", "Nenita", "Francis",
];
export const LAST = [
  "Dela Cruz", "Santos", "Reyes", "Garcia", "Bautista", "Villareal", "Mercado", "Ramos", "Aquino", "Navarro",
  "Pangilinan", "Soriano", "Cabrera", "Domingo", "Magsaysay-Lim", "Tan", "Hernandez", "Lacson", "Estrada", "De Guzman",
  "Concepcion", "Macaraeg", "Valdez", "Agustin", "Pineda", "Salazar", "Ocampo", "Briones", "Cruz-Villanueva",
];
const STREETS = [
  "Rizal Street", "Mabini Extension", "Sampaguita Street", "Narra Avenue", "Bonifacio Road", "Kalayaan Street", "Acacia Extension",
  "Maharlika Street", "P. Burgos Street", "Dahlia Street", "Del Pilar Street", "Ilang-Ilang Street", "Molave Drive", "Luna Street",
];
const BARANGAYS = ["Brgy. Poblacion", "Brgy. San Roque", "Brgy. Sta. Cruz", "Brgy. Bagong Silang", "Brgy. Mabolo", "Brgy. Dalig"];
const COMPANIES = ["Dalisay Design Studio Inc.", "Klinika ni Dr. Tolentino", "Mabuhay Dental Rooms", "Bayanihan Co-working"];

/** Small seeded PRNG (mulberry32) so fixtures are stable between reloads. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(list: readonly T[], i: number): T {
  return list[((i % list.length) + list.length) % list.length] as T;
}

/** A local working-day time (what a crew member sees), stored as UTC. */
function at(day: Date, dayOffset: number, hour: number, minute = 0): string {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + dayOffset, hour, minute).toISOString();
}

const slug = (name: string) =>
  name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z]+/g, ".")
    .replace(/^\.|\.$/g, "");

export function createSeed(now: Date = new Date()): MockDb {
  const r = rng(20261206);
  const int = (min: number, max: number) => Math.floor(min + r() * (max - min + 1));
  const ms = now.getTime();
  const minutes = (m: number) => new Date(ms + m * 60_000).toISOString();
  const days = (d: number) => minutes(d * 24 * 60);

  // Customers: 54, with a few companies, missing emails and one very long name.
  const customers: Customer[] = Array.from({ length: 54 }, (_, i) => {
    const isCompany = i % 13 === 5;
    const name = isCompany ? pick(COMPANIES, i) : `${pick(FIRST, i * 7 + 3)} ${pick(LAST, i * 5 + 1)}`;
    const noEmail = r() < 0.16;
    return {
      id: `cus-${i + 1}`,
      name,
      email: noEmail ? null : `${slug(name)}@example.ph`,
      phone: `+63 9${int(10, 89)} ${String(int(0, 999)).padStart(3, "0")} ${String(int(0, 9999)).padStart(4, "0")}`,
      cityId: pick(cities, i * 3 + (i % 5 === 0 ? 1 : 0)).id,
      jobsCount: 0,
      lifetimeValueMinor: 0,
      lastJobAt: null,
      createdAt: days(-int(3, 420)),
    };
  });

  const crewIn = (cityId: string, serviceId: string) =>
    staff.filter((s) => s.kind !== "CITY_MANAGER" && s.active && s.cityId === cityId && s.serviceIds.includes(serviceId));

  // Today's plan for the crew demo personas (kept from Phase 1 so Today stays meaningful).
  const todayPlan: Array<[assignee: string, dayOffset: number, hour: number, status: Job["status"], service: string]> = [
    ["usr-rosa", 0, 8, "DONE", "svc-regular"],
    ["usr-rosa", 0, 11, "IN_PROGRESS", "svc-deep"],
    ["usr-rosa", 0, 15, "SCHEDULED", "svc-regular"],
    ["usr-rosa", 0, 17, "SCHEDULED", "svc-regular"],
    ["usr-rosa", 1, 9, "SCHEDULED", "svc-deep"],
    ["usr-jonah", 0, 9, "SCHEDULED", "svc-office"],
    ["usr-priya", 0, 13, "SCHEDULED", "svc-window"],
    ["usr-fernhollow", 0, 10, "SCHEDULED", "svc-tenancy"],
    ["usr-fernhollow", 0, 15, "SCHEDULED", "svc-carpet"],
    ["usr-ines", 0, 9, "IN_PROGRESS", "svc-deep"],
    ["usr-tomasz", 0, 12, "SCHEDULED", "svc-carpet"],
    ["usr-larch", 0, 13, "SCHEDULED", "svc-window"],
    ["usr-kofi", 0, 10, "SCHEDULED", "svc-regular"],
    ["usr-lena", 0, 8, "DONE", "svc-office"],
    ["usr-aled", 0, 11, "SCHEDULED", "svc-deep"],
  ];

  const jobs: Job[] = [];
  const addJob = (assigneeId: string, cityId: string, serviceId: string, dayOffset: number, hour: number, status: Job["status"], customer: Customer) => {
    const i = jobs.length;
    const start = at(now, dayOffset, hour, pick([0, 0, 15, 30, 45], i));
    const durationMin = Math.round((DURATION_H[serviceId] ?? 2) * 60);
    // The plan is written in clock hours, so a job planned as in progress may not have started yet
    // at the time of seeding. Repair that once here; the live layer never reverts a started job.
    if (status === "IN_PROGRESS" && Date.parse(start) > ms) status = "SCHEDULED";
    const [lo, hi] = PRICE_RANGE[serviceId] ?? [150_000, 300_000];
    jobs.push({
      id: `job-${i + 1}`,
      reference: `JB-${String(1040 + i)}`,
      customerName: customer.name,
      address: `${int(2, 188)} ${pick(STREETS, i * 3)}, ${pick(BARANGAYS, i)}`,
      cityId,
      serviceId,
      status,
      assigneeId,
      startsAt: start,
      endsAt: new Date(Date.parse(start) + durationMin * 60_000).toISOString(),
      // Somewhere in the service's range, on an uneven amount: real quotes include extras and discounts.
      priceMinor: Math.round((lo + r() * (hi - lo)) / 5_000) * 5_000 + pick([0, 0, 2_500, 7_500, 12_000, 0, 4_000], i),
    });
  };

  for (const [assigneeId, dayOffset, hour, status, serviceId] of todayPlan) {
    const member = staff.find((s) => s.id === assigneeId);
    const cityId = member?.cityId ?? "city-santa-aurelia";
    const local = customers.filter((c) => c.cityId === cityId);
    addJob(assigneeId, cityId, serviceId, dayOffset, hour, status, pick(local.length ? local : customers, jobs.length * 5));
  }

  // History and the coming week: ~110 jobs from 60 days back to 9 days ahead.
  for (let n = 0; n < 112; n++) {
    const dayOffset = n % 9 === 0 ? int(1, 9) : -int(1, 60);
    const customer = pick(customers, int(0, customers.length - 1));
    const serviceId = pick(services, int(0, services.length - 1)).id;
    const crew = crewIn(customer.cityId, serviceId);
    const anyCrew = staff.filter((s) => s.kind !== "CITY_MANAGER" && s.active && s.cityId === customer.cityId);
    const assignee = pick(crew.length ? crew : anyCrew.length ? anyCrew : staff.filter((s) => s.kind === "STAFF"), n);
    let status: Job["status"];
    if (dayOffset > 0) status = r() < 0.06 ? "CANCELLED" : "SCHEDULED";
    else if (r() < 0.07) status = "CANCELLED";
    else if (dayOffset < -12) status = r() < 0.86 ? "PAID" : "DONE";
    else status = r() < 0.45 ? "PAID" : "DONE";
    addJob(assignee.id, customer.cityId, serviceId, dayOffset, int(8, 16), status, customer);
  }

  // Customer roll-ups from completed jobs.
  for (const customer of customers) {
    const done = jobs.filter((j) => j.customerName === customer.name && (j.status === "DONE" || j.status === "PAID") && Date.parse(j.startsAt) < ms);
    customer.jobsCount = done.length;
    customer.lifetimeValueMinor = done.reduce((sum, j) => sum + (j.priceMinor ?? 0), 0);
    customer.lastJobAt = done.map((j) => j.startsAt).sort().at(-1) ?? null;
  }

  // Invoices: one per completed job in the past, in the shape of the Phase 4a contract (lines, payments, VAT from the shared function).
  // Random draws below are kept exactly as before, so everything seeded after them (leads, campaigns) stays the same.
  const invoices: InvoiceDetail[] = [];
  const completed = jobs
    .filter((j) => (j.status === "DONE" || j.status === "PAID") && Date.parse(j.startsAt) < ms - 6 * 3600_000)
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  completed.forEach((job, i) => {
    const issued = Math.min(Date.parse(job.endsAt) + int(1, 30) * 3600_000, ms - 2 * 3600_000);
    const terms = i % 4 === 0 ? 14 : 7;
    const due = issued + terms * 24 * 3600_000;
    let paidAt: string | null = null;
    let isDraft = false;
    if (job.status === "PAID") {
      // Recent ones are capped just before now, a little apart from each other, so the payments list does not show one shared minute.
      paidAt = new Date(Math.max(issued, Math.min(issued + int(2, 26) * 24 * 3600_000 + int(0, 600) * 60_000, ms - 3600_000 - (completed.length - i) * 47 * 60_000))).toISOString();
    } else if (ms - issued < 3 * 24 * 3600_000 && r() < 0.6) isDraft = true;
    if (!isDraft && !paidAt && due < ms && i % 3 === 0) int(2, 6);

    const serviceName = services.find((s) => s.id === job.serviceId)?.name ?? "Cleaning";
    const price = job.priceMinor ?? 0;
    const extra = price > 300_000 && i % 3 === 0 ? 45_000 : 0;
    const lines: InvoiceDetail["lines"] = [
      { id: `inv-${i + 1}-line-1`, priceItemId: null, description: serviceName, quantity: 1, unitPriceMinor: price - extra, lineTotalMinor: price - extra, sort: 0 },
      ...(extra ? [{ id: `inv-${i + 1}-line-2`, priceItemId: null, description: "Inside the fridge", quantity: 1, unitPriceMinor: extra, lineTotalMinor: extra, sort: 1 }] : []),
    ];
    const subtotal = lines.reduce((sum, l) => sum + l.lineTotalMinor, 0);
    const discountMinor = i % 7 === 3 ? Math.round((subtotal * 0.05) / 100) * 100 : 0;
    const base = computeInvoiceTotals({ lines: lines.map((l) => ({ quantity: l.quantity, unitPriceMinor: l.unitPriceMinor })), discountMinor });

    const payments: InvoiceDetail["payments"] = [];
    const methods = ["BANK_TRANSFER", "CASH", "CARD", "BANK_TRANSFER"] as const;
    const payment = (n: number, kind: "DEPOSIT" | "PAYMENT", amountMinor: number, at: string): InvoicePaymentInput & InvoiceDetail["payments"][number] => ({
      id: `inv-${i + 1}-pay-${n}`,
      invoiceId: `inv-${i + 1}`,
      quoteId: null,
      kind,
      status: "SUCCEEDED",
      method: methods[i % methods.length] ?? "CASH",
      currency: "PHP",
      amountMinor,
      refundedMinor: 0,
      paidAt: at,
      createdAt: at,
    });
    const voided = !isDraft && !paidAt && i % 13 === 5;
    if (paidAt) payments.push(payment(1, "PAYMENT", base.totalMinor, paidAt));
    else if (!isDraft && !voided && i % 5 === 2) payments.push(payment(1, "DEPOSIT", Math.max(100, Math.round((base.totalMinor * 0.3) / 100) * 100), new Date(issued).toISOString()));
    const t = computeInvoiceTotals({ lines: lines.map((l) => ({ quantity: l.quantity, unitPriceMinor: l.unitPriceMinor })), discountMinor, payments });
    const status: InvoiceDetail["status"] = isDraft ? "DRAFT" : voided ? "VOID" : t.paidMinor >= t.totalMinor ? "PAID" : t.paidMinor > 0 ? "PART_PAID" : "SENT";
    const issuedAt = isDraft ? null : new Date(issued).toISOString();
    const dueAt = isDraft ? null : new Date(due).toISOString();
    const customerId = customers.find((c) => c.name === job.customerName)?.id ?? `cus-of-${job.id}`;
    invoices.push({
      id: `inv-${i + 1}`,
      // Numbering skips two: real books are never perfectly sequential. Same format as the database: INV- and six digits.
      number: `INV-${String(123 + i + (i > 30 ? 2 : 0)).padStart(6, "0")}`,
      customerName: job.customerName,
      customerId,
      cityId: job.cityId,
      status,
      isOverdue: isInvoiceOverdue({ status, dueAt, totalMinor: t.totalMinor, paidMinor: t.paidMinor }, new Date(ms)),
      currency: "PHP",
      subtotalMinor: t.subtotalMinor,
      discountMinor: t.discountMinor,
      taxMinor: t.taxMinor,
      totalMinor: t.totalMinor,
      paidMinor: t.paidMinor,
      amountDueMinor: t.amountDueMinor,
      creditMinor: t.creditMinor,
      vatRateBps: t.vatRateBps,
      issuedAt,
      dueAt,
      paidAt: status === "PAID" ? paidAt : null,
      jobReference: job.reference,
      jobId: job.id,
      quoteId: null,
      lastReminderAt: null,
      discountReason: discountMinor > 0 ? "Loyal customer, third clean this year." : null,
      lines,
      payments,
      voidedAt: voided ? new Date(issued + 24 * 3600_000).toISOString() : null,
      voidReason: voided ? "The customer moved the cleaning to another date, so this is re-issued." : null,
      createdAt: new Date(issued).toISOString(),
    });
  });

  // Leads: 52. Open ones carry a live first-reply countdown; older ones have moved on.
  const channels = ["GOOGLE_ADS", "META_ADS", "ORGANIC", "REFERRAL", "DIRECT", "GOOGLE_ADS", "ORGANIC"] as const;
  const campaignFor = (channel: Lead["source"]["channel"], i: number) =>
    channel === "GOOGLE_ADS"
      ? pick(["Deep clean, spring", "End of tenancy, search"], i)
      : channel === "META_ADS"
        ? pick(["Move-out offer", "Office reopening"], i)
        : undefined;
  const owners = (cityId: string) => staff.filter((s) => s.cityId === cityId && s.active).map((s) => s.id);
  // Minutes until (or since) the first-reply deadline for the 10 open leads.
  const openSla = [-4, -23, -2, -61, 6, 11, 13, 38, 52, 70];
  const leads: Lead[] = Array.from({ length: 52 }, (_, i) => {
    const channel = pick(channels, i * 3 + (i % 4));
    const cityId = pick(cities, i * 5 + (i % 3)).id;
    const isOpen = i < openSla.length;
    const ageMin = isOpen ? int(3, 140) : int(180, 60 * 24 * 58);
    const createdAt = minutes(-ageMin);
    const status: Lead["status"] = isOpen
      ? i % 3 === 0
        ? "NEW"
        : "ASSIGNED"
      : pick(["CONTACTED", "QUOTED", "BOOKED", "BOOKED", "LOST", "QUOTED", "BOOKED", "CONTACTED", "LOST"], i);
    const ownerIds = owners(cityId);
    const replyMin = isOpen ? null : pick([3, 7, 9, 12, 4, 26, 41, 8, 14, 95, 6, 11], i);
    const name = `${pick(FIRST, i * 11 + 2)} ${pick(LAST, i * 7 + 4)}`;
    return {
      id: `lead-${i + 1}`,
      customerName: i === 14 ? "Maria Anastacia Villanueva-Dela Cruz" : name,
      phone: `+63 9${int(10, 89)} ${String(int(0, 999)).padStart(3, "0")} ${String(int(0, 9999)).padStart(4, "0")}`,
      email: r() < 0.22 ? null : `${slug(name)}@example.ph`,
      cityId,
      serviceId: pick(services, i * 2 + (i % 5)).id,
      status,
      source: { channel, campaign: campaignFor(channel, i) },
      assigneeId: status === "NEW" ? null : pick(ownerIds.length ? ownerIds : ["usr-dana"], i),
      createdAt,
      slaDueAt: isOpen ? minutes(openSla[i] ?? 15) : new Date(Date.parse(createdAt) + 15 * 60_000).toISOString(),
      firstReplyAt: replyMin === null ? null : new Date(Date.parse(createdAt) + replyMin * 60_000).toISOString(),
    };
  });

  // Some bookings come from the search ads, so the ad report has bookings to show. No random draws, so nothing else moves.
  leads
    .filter((l) => l.status === "BOOKED" && l.source.channel !== "GOOGLE_ADS" && l.source.channel !== "META_ADS")
    .forEach((l, i) => {
      if (i % 2 === 0) l.source = { channel: "GOOGLE_ADS", campaign: i % 4 === 0 ? "Deep clean, spring" : "End of tenancy, search" };
    });

  const campaigns: CampaignSpend[] = [
    { channel: "GOOGLE_ADS", campaign: "Deep clean, spring", spendMinor: 1_842_650 },
    { channel: "GOOGLE_ADS", campaign: "End of tenancy, search", spendMinor: 1_296_400 },
    { channel: "META_ADS", campaign: "Move-out offer", spendMinor: 873_150 },
    { channel: "META_ADS", campaign: "Office reopening", spendMinor: 348_920 },
  ];

  // One record entered twice (same email, new number), so merging can be shown. Added last: it changes no other data.
  const twice = customers.find((c) => c.email && c.jobsCount > 0);
  if (twice) {
    customers.push({ ...twice, id: "cus-dup-1", name: twice.name.replace(/^(\S)\S+/, "$1."), phone: "+63 917 555 0142", jobsCount: 0, lifetimeValueMinor: 0, lastJobAt: null, createdAt: days(-2) });
  }

  return {
    seededOn: now.toISOString().slice(0, 10),
    settings: { companyName: "Lumbayan Demo Cleaning Co.", defaultCityId: "city-santa-aurelia", leadSlaMinutes: 15, currency: "PHP" },
    cities,
    services,
    staff,
    personas,
    leads,
    customers,
    jobs,
    invoices,
    campaigns,
    readNotifications: [],
  };
}

/** A business with its setup done (cities, services, staff) but no activity yet. Dev switch: `?data=empty`. */
export function createEmptySeed(now: Date = new Date()): MockDb {
  const base = createSeed(now);
  return { ...base, leads: [], customers: [], jobs: [], invoices: [], campaigns: [], readNotifications: [] };
}

function hostileInvoice(
  inv: InvoiceDetail,
  o: { customerName: string; number: string; unitPriceMinor: number; lineName: string; overdueDays: number; now: Date },
): void {
  const lines = [{ id: `${inv.id}-line-1`, priceItemId: null, description: o.lineName, quantity: 1, unitPriceMinor: o.unitPriceMinor, lineTotalMinor: o.unitPriceMinor, sort: 0 }];
  const t = computeInvoiceTotals({ lines: [{ quantity: 1, unitPriceMinor: o.unitPriceMinor }] });
  const dueAt = new Date(o.now.getTime() - o.overdueDays * 86_400_000).toISOString();
  Object.assign(inv, {
    customerName: o.customerName,
    number: o.number,
    status: "SENT",
    isOverdue: true,
    subtotalMinor: t.subtotalMinor,
    discountMinor: 0,
    discountReason: null,
    taxMinor: t.taxMinor,
    totalMinor: t.totalMinor,
    paidMinor: 0,
    amountDueMinor: t.amountDueMinor,
    creditMinor: 0,
    lines,
    payments: [],
    paidAt: null,
    voidedAt: null,
    voidReason: null,
    issuedAt: new Date(o.now.getTime() - (o.overdueDays + 7) * 86_400_000).toISOString(),
    dueAt,
  });
}

const LONG_NAME = "Maria Cristina Fernandez-Villanueva de la Concepcion-Montemayor y Aquino-Santos";
const LONG_WORD = "Supercalifragilisticexpialidocious".repeat(4);

/** The normal seed with its first rows made hostile: very long names, emails, addresses, amounts and gaps. Dev switch: `?data=hostile`. */
export function createHostileSeed(now: Date = new Date()): MockDb {
  const db = createSeed(now);
  const longEmail = `${"very.long.address.".repeat(5)}x@${"subdomain.".repeat(6)}example.test`;
  db.customers.forEach((c, i) => {
    if (i === 0) Object.assign(c, { name: LONG_NAME, email: longEmail, lifetimeValueMinor: 987_654_321_000, jobsCount: 12345, lastJobAt: new Date(now.getTime() - 60_000).toISOString() });
    if (i === 1) Object.assign(c, { name: LONG_WORD, email: null, phone: "", lastJobAt: new Date(now.getTime() - 120_000).toISOString() });
    if (i === 2) Object.assign(c, { email: null, phone: "", lifetimeValueMinor: 0, jobsCount: 0, lastJobAt: new Date(now.getTime() - 180_000).toISOString() });
  });
  db.leads.forEach((l, i) => {
    if (i === 0) Object.assign(l, { customerName: LONG_NAME, email: longEmail });
    if (i === 1) Object.assign(l, { customerName: LONG_WORD, email: null, phone: "" });
    if (i === 2) Object.assign(l, { source: { channel: "META_ADS", campaign: "A campaign name that goes on and on about spring deep cleaning for large family homes" } });
  });
  db.jobs.forEach((j, i) => {
    if (i === 0) Object.assign(j, { customerName: LONG_NAME, address: `${LONG_WORD} Street, Barangay ${LONG_WORD}`, priceMinor: 987_654_321_000, reference: "JB-LIVE-1796634312807", status: "SCHEDULED", startsAt: new Date(now.getTime() + 11 * 86_400_000).toISOString(), endsAt: new Date(now.getTime() + 11 * 86_400_000 + 7_200_000).toISOString() });
    if (i === 1) Object.assign(j, { customerName: LONG_WORD, priceMinor: null, status: "SCHEDULED", startsAt: new Date(now.getTime() + 11 * 86_400_000 - 3_600_000).toISOString(), endsAt: new Date(now.getTime() + 11 * 86_400_000).toISOString() });
    if (i === 3) Object.assign(j, { customerName: LONG_NAME, address: `${LONG_WORD}, Barangay ${LONG_WORD}`, priceMinor: 987_654_321_000 });
    if (i === 2) Object.assign(j, { assigneeId: null, address: "", status: "SCHEDULED", startsAt: new Date(now.getTime() + 11 * 86_400_000 - 7_200_000).toISOString(), endsAt: new Date(now.getTime() + 11 * 86_400_000 - 3_600_000).toISOString() });
  });
  db.invoices.forEach((inv, i) => {
    // The first two invoices are sent and long overdue; amounts are kept consistent (lines, VAT, total) so the detail adds up.
    if (i === 0) hostileInvoice(inv, { customerName: LONG_NAME, number: "INV-LIVE-1796634312807", unitPriceMinor: 1_900_000_000, lineName: `${LONG_WORD} deep cleaning of a very large house`, overdueDays: 50, now });
    if (i === 1) hostileInvoice(inv, { customerName: LONG_WORD, number: inv.number, unitPriceMinor: 0, lineName: "A line with no charge", overdueDays: 49, now });
  });
  return db;
}
