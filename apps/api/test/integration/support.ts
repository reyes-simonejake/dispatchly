import { randomBytes } from "node:crypto";
import { hash } from "@node-rs/argon2";
import { PrismaClient } from "@prisma/client";

/** Shared fixtures for the Phase 2 integration tests. Fictional data only. Needs a MIGRATED database at DATABASE_URL. */
export const DB_URL = process.env.DATABASE_URL;
if (!DB_URL) throw new Error("test:integration needs DATABASE_URL (see handoffs/2026-12-07-backend-to-qa.md)");

export const PASSWORD = "demo-password-for-tests";

/** Deterministic ids in their own namespace so cleanup never touches other tests' rows. */
export const id = (kind: string, n: number) => `0f${kind.padEnd(2, "0").slice(0, 2)}0000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const F = {
  company: id("c0", 1),
  otherCompany: id("c0", 2),
  slug: "p2-fixture-co",
  otherSlug: "p2-other-co",
  widgetKey: `wk_${"b".repeat(32)}`,
  cityA: id("c1", 1),
  cityB: id("c1", 2),
  otherCity: id("c1", 3),
  svcRegular: id("5e", 1),
  svcDeep: id("5e", 2),
  admin: id("ab", 1),
  mgrA: id("ab", 2),
  mgrB: id("ab", 3),
  staffA1: id("ab", 4),
  staffA2: id("ab", 5),
  staffA3: id("ab", 6),
  sub: id("ab", 7),
  inactive: id("ab", 8),
  otherUser: id("ab", 9),
} as const;

export function ownerClient(): PrismaClient {
  return new PrismaClient({ datasources: { db: { url: DB_URL! } } });
}

const HOURS_ALL_DAY = { mon: [["00:00", "23:59"]], tue: [["00:00", "23:59"]], wed: [["00:00", "23:59"]], thu: [["00:00", "23:59"]], fri: [["00:00", "23:59"]], sat: [["00:00", "23:59"]], sun: [["00:00", "23:59"]] };

export async function cleanup(owner: PrismaClient): Promise<void> {
  const where = { companyId: { in: [F.company, F.otherCompany] } };
  // The owner is a superuser here: replica mode switches off the append-only triggers and FK actions for this
  // transaction only, so fixture audit rows and routing decisions can be removed. Never done by the application.
  await owner.$transaction([
    owner.$executeRaw`SET LOCAL session_replication_role = replica`,
    owner.$executeRaw`DELETE FROM "audit_logs" WHERE "companyId" IN (${F.company}::uuid, ${F.otherCompany}::uuid)`,
    owner.$executeRaw`DELETE FROM "lead_routing_decisions" WHERE "companyId" IN (${F.company}::uuid, ${F.otherCompany}::uuid)`,
  ]);
  // messages are append-only: same trigger-off path, before the rows they point at.
  await owner.$transaction([
    owner.$executeRaw`SET LOCAL session_replication_role = replica`,
    owner.$executeRaw`DELETE FROM "messages" WHERE "companyId" IN (${F.company}::uuid, ${F.otherCompany}::uuid)`,
  ]);
  await owner.leadEvent.deleteMany({ where });
  await owner.customerNote.deleteMany({ where });
  // Phase 3: job-side tables (some append-only) go first, with triggers off; then bookings, quotes and the price list.
  await owner.$transaction([
    owner.$executeRaw`SET LOCAL session_replication_role = replica`,
    // Phase 4c: pay history (frozen once approved) before the jobs and invoices it points at. The jobs' pay facts go with the jobs.
    owner.$executeRaw`DELETE FROM "pay_adjustment_keys" WHERE "companyId" IN (${F.company}::uuid, ${F.otherCompany}::uuid)`,
    owner.$executeRaw`DELETE FROM "pay_run_warnings" WHERE "companyId" IN (${F.company}::uuid, ${F.otherCompany}::uuid)`,
    owner.$executeRaw`DELETE FROM "pay_lines" WHERE "companyId" IN (${F.company}::uuid, ${F.otherCompany}::uuid)`,
    owner.$executeRaw`DELETE FROM "pay_statements" WHERE "companyId" IN (${F.company}::uuid, ${F.otherCompany}::uuid)`,
    owner.$executeRaw`DELETE FROM "pay_runs" WHERE "companyId" IN (${F.company}::uuid, ${F.otherCompany}::uuid)`,
    owner.$executeRaw`DELETE FROM "commission_earnings" WHERE "companyId" IN (${F.company}::uuid, ${F.otherCompany}::uuid)`,
    owner.$executeRaw`DELETE FROM "commission_rules" WHERE "companyId" IN (${F.company}::uuid, ${F.otherCompany}::uuid)`,
    // Phase 4a: invoices, lines, payments and refunds are legal records (no DELETE for the app; a trigger refuses the owner). Fixture rows only.
    owner.$executeRaw`DELETE FROM "payment_anomalies" WHERE "companyId" IN (${F.company}::uuid, ${F.otherCompany}::uuid)`,
    // Phase 4b: events of these companies, plus the tests' own events that matched nothing (they have no company).
    owner.$executeRaw`DELETE FROM "webhook_events" WHERE "companyId" IN (${F.company}::uuid, ${F.otherCompany}::uuid) OR "eventId" LIKE 'evt_it4b_%'`,
    owner.$executeRaw`DELETE FROM "refunds" WHERE "companyId" IN (${F.company}::uuid, ${F.otherCompany}::uuid)`,
    owner.$executeRaw`DELETE FROM "payments" WHERE "companyId" IN (${F.company}::uuid, ${F.otherCompany}::uuid)`,
    owner.$executeRaw`DELETE FROM "invoice_lines" WHERE "companyId" IN (${F.company}::uuid, ${F.otherCompany}::uuid)`,
    owner.$executeRaw`DELETE FROM "invoices" WHERE "companyId" IN (${F.company}::uuid, ${F.otherCompany}::uuid)`,
    owner.$executeRaw`DELETE FROM "job_photos" WHERE "companyId" IN (${F.company}::uuid, ${F.otherCompany}::uuid)`,
    owner.$executeRaw`DELETE FROM "job_status_events" WHERE "companyId" IN (${F.company}::uuid, ${F.otherCompany}::uuid)`,
    owner.$executeRaw`DELETE FROM "schedule_overrides" WHERE "companyId" IN (${F.company}::uuid, ${F.otherCompany}::uuid)`,
    owner.$executeRaw`DELETE FROM "checklist_items" WHERE "companyId" IN (${F.company}::uuid, ${F.otherCompany}::uuid)`,
    owner.$executeRaw`DELETE FROM "job_assignments" WHERE "companyId" IN (${F.company}::uuid, ${F.otherCompany}::uuid)`,
    owner.$executeRaw`DELETE FROM "jobs" WHERE "companyId" IN (${F.company}::uuid, ${F.otherCompany}::uuid)`,
    owner.$executeRaw`DELETE FROM "bookings" WHERE "companyId" IN (${F.company}::uuid, ${F.otherCompany}::uuid)`,
    owner.$executeRaw`DELETE FROM "time_off" WHERE "companyId" IN (${F.company}::uuid, ${F.otherCompany}::uuid)`,
    owner.$executeRaw`DELETE FROM "checklist_templates" WHERE "companyId" IN (${F.company}::uuid, ${F.otherCompany}::uuid)`,
    owner.$executeRaw`DELETE FROM "price_items" WHERE "companyId" IN (${F.company}::uuid, ${F.otherCompany}::uuid)`,
    owner.$executeRaw`DELETE FROM "service_areas" WHERE "companyId" IN (${F.company}::uuid, ${F.otherCompany}::uuid)`,
  ]);
  await owner.quote.deleteMany({ where });
  await owner.lead.deleteMany({ where });
  await owner.address.deleteMany({ where });
  // merged customers point at their survivor: unlinking is blocked by trigger, so delete them with triggers off
  await owner.$transaction([
    owner.$executeRaw`SET LOCAL session_replication_role = replica`,
    owner.$executeRaw`DELETE FROM "customers" WHERE "companyId" IN (${F.company}::uuid, ${F.otherCompany}::uuid)`,
  ]);
  await owner.refreshToken.deleteMany({ where });
  await owner.userService.deleteMany({ where });
  await owner.userCity.deleteMany({ where });
  await owner.user.deleteMany({ where });
  await owner.campaign.deleteMany({ where }); // its ad costs go with it
  await owner.service.deleteMany({ where });
  await owner.$executeRaw`UPDATE "companies" SET "defaultCityId" = NULL WHERE "id" IN (${F.company}::uuid, ${F.otherCompany}::uuid)`;
  await owner.city.deleteMany({ where });
}

/** Creates one fixture company ("Fixture Co") with two cities, two services and a user of every role. */
export async function seedFixtures(owner: PrismaClient): Promise<void> {
  await cleanup(owner);
  const passwordHash = await hash(PASSWORD);
  await owner.company.upsert({
    where: { id: F.company },
    update: { slug: F.slug, widgetKey: F.widgetKey, leadSlaMinutes: 15 },
    create: { id: F.company, name: "Fixture Co", slug: F.slug, widgetKey: F.widgetKey, leadSlaMinutes: 15 },
  });
  await owner.company.upsert({ where: { id: F.otherCompany }, update: {}, create: { id: F.otherCompany, name: "Other Fixture Co", slug: F.otherSlug } });
  await owner.city.createMany({
    data: [
      { id: F.cityA, companyId: F.company, name: "Fixture A", slug: "fixture-a", timezone: "Asia/Manila", serviceAreaCodes: [] },
      { id: F.cityB, companyId: F.company, name: "Fixture B", slug: "fixture-b", timezone: "Asia/Manila", serviceAreaCodes: [] },
      { id: F.otherCity, companyId: F.otherCompany, name: "Other City", slug: "other-city", timezone: "Asia/Manila", serviceAreaCodes: [] },
    ],
  });
  await owner.service.createMany({
    data: [
      { id: F.svcRegular, companyId: F.company, name: "Regular clean", slug: "regular-clean" },
      { id: F.svcDeep, companyId: F.company, name: "Deep clean", slug: "deep-clean" },
    ],
  });
  const u = (uid: string, name: string, role: "ADMIN" | "CITY_MANAGER" | "STAFF" | "SUBCONTRACTOR", extra: Record<string, unknown> = {}) => ({
    id: uid, companyId: F.company, email: `${name.toLowerCase().replace(/\s+/g, ".")}@fixture.test`, name, passwordHash, role, workingHours: HOURS_ALL_DAY, ...extra,
  });
  await owner.user.createMany({
    data: [
      u(F.admin, "Ana Admin", "ADMIN"),
      u(F.mgrA, "Mia Manager A", "CITY_MANAGER", { leadCapacity: 20 }),
      u(F.mgrB, "Max Manager B", "CITY_MANAGER", { leadCapacity: 20 }),
      u(F.staffA1, "Sam Staff One", "STAFF", { leadCapacity: 2, routingWeight: 1 }),
      u(F.staffA2, "Sol Staff Two", "STAFF", { leadCapacity: 2, routingWeight: 1 }),
      u(F.staffA3, "Sky Staff Three", "STAFF", { leadCapacity: 2, routingWeight: 1 }),
      u(F.sub, "Subi Crew", "SUBCONTRACTOR"),
      u(F.inactive, "Ivy Inactive", "STAFF", { active: false }),
    ],
  });
  await owner.user.create({
    data: { id: F.otherUser, companyId: F.otherCompany, email: "ola.other@fixture.test", name: "Ola Other", passwordHash, role: "ADMIN" },
  });
  await owner.userCity.createMany({
    data: [
      { userId: F.mgrA, cityId: F.cityA, companyId: F.company },
      { userId: F.mgrB, cityId: F.cityB, companyId: F.company },
      { userId: F.staffA1, cityId: F.cityA, companyId: F.company },
      { userId: F.staffA2, cityId: F.cityA, companyId: F.company },
      { userId: F.staffA3, cityId: F.cityA, companyId: F.company },
      { userId: F.sub, cityId: F.cityA, companyId: F.company },
    ],
  });
  await owner.userService.createMany({
    data: [F.mgrA, F.staffA1, F.staffA2, F.staffA3].flatMap((userId) => [
      { userId, serviceId: F.svcRegular, companyId: F.company },
      { userId, serviceId: F.svcDeep, companyId: F.company },
    ]),
  });
}

export const randomSecret = () => randomBytes(24).toString("hex");
export const emailOf = (name: string) => `${name.toLowerCase().replace(/\s+/g, ".")}@fixture.test`;
