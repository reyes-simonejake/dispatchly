/**
 * Small fictional fixtures for the mock API. Every name, city and company here is
 * invented. This is deliberately independent of prisma/seed (owned by the db role).
 * Times are generated relative to the seed day so "today" always has jobs.
 */
import type {
  City,
  CompanySettings,
  Customer,
  Invoice,
  Job,
  Lead,
  Persona,
  Service,
  StaffMember,
} from "@/api/types";

export interface MockDb {
  seededOn: string;
  settings: CompanySettings;
  cities: City[];
  services: Service[];
  staff: StaffMember[];
  personas: Persona[];
  leads: Lead[];
  customers: Customer[];
  jobs: Job[];
  invoices: Invoice[];
}

const cities: City[] = [
  { id: "city-ashmoor", name: "Ashmoor" },
  { id: "city-wrenfield", name: "Wrenfield" },
  { id: "city-kestrel", name: "Kestrel Bay" },
  { id: "city-corvale", name: "Corvale" },
];

const services: Service[] = [
  { id: "svc-regular", name: "Regular clean" },
  { id: "svc-deep", name: "Deep clean" },
  { id: "svc-tenancy", name: "End of tenancy" },
  { id: "svc-office", name: "Office clean" },
  { id: "svc-carpet", name: "Carpet care" },
  { id: "svc-window", name: "Window clean" },
];

const staff: StaffMember[] = [
  { id: "usr-dana", name: "Dana Whitlock", kind: "CITY_MANAGER", cityId: "city-ashmoor", serviceIds: [], active: true },
  { id: "usr-theo", name: "Theo Marchetti", kind: "CITY_MANAGER", cityId: "city-wrenfield", serviceIds: [], active: true },
  { id: "usr-rosa", name: "Rosa Quill", kind: "STAFF", cityId: "city-ashmoor", serviceIds: ["svc-regular", "svc-deep"], active: true },
  { id: "usr-jonah", name: "Jonah Pell", kind: "STAFF", cityId: "city-ashmoor", serviceIds: ["svc-regular", "svc-office"], active: true },
  { id: "usr-ines", name: "Ines Varga", kind: "STAFF", cityId: "city-wrenfield", serviceIds: ["svc-deep", "svc-tenancy"], active: true },
  { id: "usr-kofi", name: "Kofi Ansah", kind: "STAFF", cityId: "city-kestrel", serviceIds: ["svc-regular", "svc-window"], active: true },
  { id: "usr-mira", name: "Mira Solberg", kind: "STAFF", cityId: "city-corvale", serviceIds: ["svc-office"], active: false },
  { id: "usr-fernhollow", name: "Fernhollow Crew", kind: "SUBCONTRACTOR", cityId: "city-ashmoor", serviceIds: ["svc-tenancy", "svc-carpet"], active: true },
  { id: "usr-larch", name: "Larch Lane Crew", kind: "SUBCONTRACTOR", cityId: "city-wrenfield", serviceIds: ["svc-carpet", "svc-window"], active: true },
];

const personas: Persona[] = [
  { id: "usr-morgan", name: "Morgan Ashby", role: "ADMIN", cityId: null, title: "Owner, all cities" },
  { id: "usr-dana", name: "Dana Whitlock", role: "CITY_MANAGER", cityId: "city-ashmoor", title: "City manager, Ashmoor" },
  { id: "usr-theo", name: "Theo Marchetti", role: "CITY_MANAGER", cityId: "city-wrenfield", title: "City manager, Wrenfield" },
  { id: "usr-rosa", name: "Rosa Quill", role: "STAFF", cityId: "city-ashmoor", title: "Cleaner, Ashmoor" },
  { id: "usr-fernhollow", name: "Fernhollow Crew", role: "SUBCONTRACTOR", cityId: "city-ashmoor", title: "Subcontractor, Ashmoor" },
];

const streets = ["Quarry Row", "Linnet Close", "Badger Lane", "Old Mill Yard", "Sorrel Way", "Copper Street", "Heron Walk", "Tannery Court"];
// Deliberately uneven: long and short names, a missing email, irregular times.
const customerNames = [
  "Farid Haddou", "Marguerite Okonjo-Whitfield", "Bo Lin", "Celia Morrow", "Dev Kalra",
  "Annelise van der Berg-Thomas", "Hal Brennick", "Isla Navarro", "Jude Okafor", "Kit Ramsden",
  "Elsie Fairbanks", "Greta Lund",
];
const leadAgesMinutes = [6, 41, 52, 137, 188, 203, 311, 362, 545, 1210, 1460, 2895];

/** A local working-day time (what a crew member sees), stored as UTC. */
function at(day: Date, dayOffset: number, hour: number, minute = 0): string {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() + dayOffset, hour, minute).toISOString();
}

function pick<T>(list: readonly T[], i: number): T {
  return list[i % list.length] as T;
}

export function createSeed(now: Date = new Date()): MockDb {
  const ms = now.getTime();
  const minutes = (m: number) => new Date(ms + m * 60_000).toISOString();

  const customers: Customer[] = customerNames.map((name, i) => ({
    id: `cus-${i + 1}`,
    name,
    email: i % 4 === 3 ? null : `${name.toLowerCase().replace(/[^a-z]+/g, ".")}@example.test`,
    phone: `07700 900${String(100 + i * 7).padStart(3, "0")}`,
    cityId: pick(cities, i).id,
    jobsCount: (i * 3) % 7,
    createdAt: minutes(-60 * 24 * (40 - i * 3)),
  }));

  const leadStatuses = ["NEW", "ASSIGNED", "CONTACTED", "QUOTED", "BOOKED", "LOST"] as const;
  const channels = ["GOOGLE_ADS", "META_ADS", "ORGANIC", "REFERRAL", "DIRECT"] as const;
  const managers = ["usr-dana", "usr-theo", "usr-rosa", "usr-jonah", "usr-ines"];
  const leads: Lead[] = Array.from({ length: 12 }, (_, i) => {
    const status = pick(leadStatuses, i);
    const channel = pick(channels, i);
    return {
      id: `lead-${i + 1}`,
      customerName: pick(customerNames, (i * 7 + 3) % customerNames.length),
      cityId: pick(cities, i).id,
      serviceId: pick(services, i).id,
      status,
      source: {
        channel,
        campaign: channel === "GOOGLE_ADS" ? "Deep clean, spring" : channel === "META_ADS" ? "Move-out offer" : undefined,
      },
      assigneeId: status === "NEW" ? null : pick(managers, i),
      createdAt: minutes(-(leadAgesMinutes[i] ?? 60)),
      // Three leads are already past their first-response SLA.
      slaDueAt: minutes(i < 3 ? -[4, 23, 2][i]! : [9, 13, 38, 52, 11, 70, 24, 45, 31][i - 3]!),
    };
  });

  const jobPlan: Array<[assignee: string, dayOffset: number, hour: number, status: Job["status"]]> = [
    ["usr-rosa", 0, 8, "DONE"],
    ["usr-rosa", 0, 11, "IN_PROGRESS"],
    ["usr-rosa", 0, 14, "SCHEDULED"],
    ["usr-rosa", 0, 16, "SCHEDULED"],
    ["usr-rosa", 1, 9, "SCHEDULED"],
    ["usr-jonah", 0, 9, "SCHEDULED"],
    ["usr-jonah", -1, 13, "PAID"],
    ["usr-fernhollow", 0, 10, "SCHEDULED"],
    ["usr-fernhollow", 0, 15, "SCHEDULED"],
    ["usr-fernhollow", -2, 9, "DONE"],
    ["usr-ines", 0, 9, "IN_PROGRESS"],
    ["usr-ines", 1, 12, "SCHEDULED"],
    ["usr-larch", 0, 13, "SCHEDULED"],
    ["usr-kofi", 0, 10, "SCHEDULED"],
    ["usr-kofi", -1, 10, "CANCELLED"],
  ];
  const jobs: Job[] = jobPlan.map(([assigneeId, dayOffset, hour, status], i) => {
    const member = staff.find((s) => s.id === assigneeId);
    return {
      id: `job-${i + 1}`,
      reference: `JB-${String(1040 + i)}`,
      customerName: pick(customerNames, i),
      address: `${12 + i * 3} ${pick(streets, i)}`,
      cityId: member?.cityId ?? "city-ashmoor",
      serviceId: pick(services, i).id,
      status,
      assigneeId,
      startsAt: at(now, dayOffset, hour),
      endsAt: at(now, dayOffset, hour + 2),
      priceMinor: [6850, 12400, 9175, 7200, 18950, 5525, 23400, 6990, 14075, 8800, 31250, 7640, 10995, 6200, 9450][i] ?? 8000,
    };
  });

  const invoiceStatuses = ["PAID", "SENT", "OVERDUE", "DRAFT"] as const;
  const invoices: Invoice[] = Array.from({ length: 8 }, (_, i) => ({
    id: `inv-${i + 1}`,
    number: `INV-${String(2201 + i)}`,
    customerName: pick(customerNames, i + 2),
    cityId: pick(cities, i).id,
    status: pick(invoiceStatuses, i),
    totalMinor: [8950, 21375, 6480, 112040, 15999, 43210, 9025, 27788][i] ?? 9900,
    issuedAt: minutes(-60 * 24 * (20 - i * 2)),
    dueAt: minutes(-60 * 24 * (6 - i * 2)),
  }));

  return {
    seededOn: now.toISOString().slice(0, 10),
    settings: {
      companyName: "Tidyfold Cleaning",
      defaultCityId: "city-ashmoor",
      leadSlaMinutes: 15,
      currency: "GBP",
    },
    cities,
    services,
    staff,
    personas,
    leads,
    customers,
    jobs,
    invoices,
  };
}
