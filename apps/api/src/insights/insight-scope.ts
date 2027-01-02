import { type InsightQuery, periodInstants, REPORT_TIME_ZONE } from "@dispatchly/shared";
import { Prisma } from "@prisma/client";
import type { Principal } from "../auth/principal.js";

/** The cities a report covers: null = every city of the company (ADMIN without a filter). RLS enforces the same again. */
export function citiesInView(principal: Principal, cityId: string | undefined): string[] | null {
  if (principal.role === "ADMIN") return cityId ? [cityId.toLowerCase()] : null;
  return cityId ? principal.cityIds.filter((c) => c.toLowerCase() === cityId.toLowerCase()) : [...principal.cityIds];
}

export const inCities = (column: Prisma.Sql, cities: string[] | null) => (cities ? Prisma.sql`AND ${column} = ANY(${cities}::uuid[])` : Prisma.empty);
const inService = (column: Prisma.Sql, serviceId: string | undefined) => (serviceId ? Prisma.sql`AND ${column} = ${serviceId}::uuid` : Prisma.empty);

type Filter = Pick<InsightQuery, "serviceId"> & { from: string; to: string };

/**
 * Finished jobs of a period with their value, what is paid of it, and the ad that brought the customer (docs/INSIGHTS.md section 2).
 * LEFT JOIN the customer: RLS hides one who belongs to another city, and their job here still counts.
 * A job has at most one invoice that is not VOID (invoices_one_live_per_job), so nothing is counted twice.
 */
export function finishedJobs(companyId: string, cities: string[] | null, q: Filter): Prisma.Sql {
  const { gte, lt } = periodInstants(q.from, q.to);
  return Prisma.sql`
    SELECT v.*, CASE WHEN v."totalMinor" > 0
                THEN round(coalesce(v."valueMinor", 0)::numeric * least(greatest(v."paidMinor", 0), v."totalMinor") / v."totalMinor") ELSE 0 END AS "collectedMinor"
    FROM (
      SELECT j."cityId", j."serviceId", j."reference", j."status", j."completedAt",
             (j."completedAt" AT TIME ZONE ${REPORT_TIME_ZONE})::date AS "day",
             coalesce(i."subtotalMinor" - i."discountMinor", q."subtotalMinor" - q."discountMinor") AS "valueMinor", i."totalMinor", i."paidMinor",
             CASE WHEN l."id" IS NULL THEN cu."firstTouchCampaignId" ELSE l."campaignId" END AS "campaignId",
             coalesce(l."channel", cu."firstTouchChannel", 'DIRECT') AS "channel", l."gclid", l."fbclid"
      FROM "jobs" j
      LEFT JOIN "customers" cu ON cu."id" = j."customerId"
      LEFT JOIN "invoices" i ON i."jobId" = j."id" AND i."status" <> 'VOID'
      LEFT JOIN "bookings" b ON b."id" = j."bookingId"
      LEFT JOIN "quotes" q ON q."id" = b."quoteId"
      LEFT JOIN "leads" l ON l."id" = q."leadId"
      WHERE j."companyId" = ${companyId}::uuid AND j."status" IN ('DONE', 'PAID') AND j."deletedAt" IS NULL
        AND j."completedAt" >= ${gte}::timestamptz AND j."completedAt" < ${lt}::timestamptz
        ${inCities(Prisma.sql`j."cityId"`, cities)} ${inService(Prisma.sql`j."serviceId"`, q.serviceId)}
    ) v`;
}

/** Leads created in a period. */
export function newLeads(companyId: string, cities: string[] | null, q: Filter): Prisma.Sql {
  const { gte, lt } = periodInstants(q.from, q.to);
  return Prisma.sql`
    SELECT l."cityId", l."serviceId", l."campaignId", l."channel", l."status" = 'BOOKED' AS "booked",
           extract(epoch FROM l."firstContactAt" - l."createdAt")::float8 / 60 AS "replyMinutes",
           (l."slaBreachedAt" IS NOT NULL OR l."firstContactAt" > l."slaDueAt"
             OR (l."firstContactAt" IS NULL AND l."status" IN ('NEW', 'ASSIGNED') AND l."slaDueAt" < now())) IS TRUE AS "late"
    FROM "leads" l
    WHERE l."companyId" = ${companyId}::uuid AND l."deletedAt" IS NULL AND l."createdAt" >= ${gte}::timestamptz AND l."createdAt" < ${lt}::timestamptz
      ${inCities(Prisma.sql`l."cityId"`, cities)} ${inService(Prisma.sql`l."serviceId"`, q.serviceId)}`;
}

/** Jobs planned to start in a period, cancelled ones included. */
export function plannedJobs(companyId: string, cities: string[] | null, q: Filter, graceMinutes: number): Prisma.Sql {
  const { gte, lt } = periodInstants(q.from, q.to);
  return Prisma.sql`
    SELECT j."cityId", j."status" = 'CANCELLED' AS "cancelled", (j."startedAt" IS NOT NULL AND j."status" <> 'CANCELLED') AS "started",
           (j."status" <> 'CANCELLED' AND j."startedAt" <= j."scheduledStart" + make_interval(mins => ${graceMinutes}::int)) IS TRUE AS "onTime"
    FROM "jobs" j
    WHERE j."companyId" = ${companyId}::uuid AND j."deletedAt" IS NULL AND j."scheduledStart" >= ${gte}::timestamptz AND j."scheduledStart" < ${lt}::timestamptz
      ${inCities(Prisma.sql`j."cityId"`, cities)} ${inService(Prisma.sql`j."serviceId"`, q.serviceId)}`;
}
