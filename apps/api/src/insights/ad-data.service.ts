import { Injectable } from "@nestjs/common";
import { CONVERSION_EXPORT_MAX_ROWS, type ConversionExportQuery, ConversionRow, type ImportAdSpendInput, type ImportAdSpendResult } from "@dispatchly/shared";
import { Prisma } from "@prisma/client";
import type { Principal } from "../auth/principal.js";
import { AuditService } from "../db/audit.service.js";
import { DbContextService } from "../db/db-context.service.js";
import { unprocessable } from "../payments/payment-problems.js";
import { finishedJobs } from "./insight-scope.js";

/** Ad costs in, paid conversions out (docs/INSIGHTS.md section 5). ADMIN only, by role guard and RLS. */
@Injectable()
export class AdDataService {
  constructor(
    private readonly db: DbContextService,
    private readonly audit: AuditService,
  ) {}

  async importSpend({ rows }: ImportAdSpendInput, principal: Principal): Promise<ImportAdSpendResult> {
    const tx = this.db.tx;
    const campaigns = new Map(
      (await tx.campaign.findMany({ where: { companyId: principal.companyId, utmCampaign: { in: [...new Set(rows.map((r) => r.campaign))] } }, select: { id: true, utmCampaign: true, channel: true, cityId: true } })).map((c) => [c.utmCampaign, c]),
    );
    const wrong = (bad: (campaign: string) => boolean, message: string) => rows.flatMap((r, i) => (bad(r.campaign) ? [{ path: `rows.${i}.campaign`, message }] : [])).slice(0, 100);
    const unknown = wrong((c) => !campaigns.has(c), "There is no campaign with this name.");
    if (unknown.length) throw unprocessable("campaign_unknown", "Some rows name a campaign that does not exist. Nothing was imported.", { errors: unknown });
    const free = wrong((c) => !["GOOGLE_ADS", "META_ADS"].includes(campaigns.get(c)!.channel), "This is not a paid ad.");
    if (free.length) throw unprocessable("campaign_not_an_ad", "Some rows give a cost to something that is not a paid ad. Nothing was imported.", { errors: free });

    // Always in the same order, so two imports at once wait for each other instead of deadlocking (SEC-87).
    const sorted = [...rows].sort((a, b) => (a.campaign < b.campaign ? -1 : a.campaign > b.campaign ? 1 : a.day < b.day ? -1 : 1));
    const values = sorted.map((r) => {
      const c = campaigns.get(r.campaign)!;
      return Prisma.sql`(gen_random_uuid(), ${principal.companyId}::uuid, ${c.cityId}::uuid, ${c.id}::uuid, ${r.day}::date, ${r.amountMinor}::int, ${r.impressions}::int, ${r.clicks}::int)`;
    });
    // xmax = 0 only on a row this statement inserted.
    const saved = await tx.$queryRaw<Array<{ added: boolean }>>`
      INSERT INTO "ad_spends" ("id", "companyId", "cityId", "campaignId", "day", "amountMinor", "impressions", "clicks") VALUES ${Prisma.join(values)}
      ON CONFLICT ("campaignId", "day") DO UPDATE SET "amountMinor" = excluded."amountMinor", "impressions" = excluded."impressions", "clicks" = excluded."clicks"
      RETURNING (xmax = 0) AS "added"`;
    for (const c of campaigns.values()) {
      const mine = rows.filter((r) => r.campaign === c.utmCampaign);
      const days = mine.map((r) => r.day).sort();
      await this.audit.record({
        action: "UPDATE", entity: "ad_spend", entityId: c.id, cityId: c.cityId,
        after: { campaign: c.utmCampaign, rows: mine.length, from: days[0]!, to: days.at(-1)!, totalMinor: mine.reduce((t, r) => t + r.amountMinor, 0) },
      });
    }
    const added = saved.filter((r) => r.added).length;
    return { added, replaced: saved.length - added };
  }

  async conversions(query: ConversionExportQuery, principal: Principal): Promise<ConversionRow[]> {
    const click = query.platform === "GOOGLE_ADS" ? Prisma.sql`f."gclid"` : Prisma.sql`f."fbclid"`;
    const tx = this.db.tx;
    await tx.$executeRaw`SET LOCAL jit = off`;
    // MATERIALIZED: find the rows, then sort, so the LIMIT cannot tempt Postgres into walking a year of jobs one by one (SEC-88).
    const rows = await tx.$queryRaw<Array<{ clickId: string; at: Date; valueMinor: number; jobReference: string }>>`
      WITH found AS MATERIALIZED (
        SELECT ${click} AS "clickId", f."completedAt" AS "at", coalesce(f."valueMinor", 0)::float8 AS "valueMinor", f."reference" AS "jobReference"
        FROM (${finishedJobs(principal.companyId, null, query)}) f WHERE f."status" = 'PAID' AND ${click} <> ''
      ) SELECT * FROM found ORDER BY "at", "jobReference" LIMIT ${CONVERSION_EXPORT_MAX_ROWS + 1}`;
    if (rows.length > CONVERSION_EXPORT_MAX_ROWS) throw unprocessable("export_too_large", `More than ${CONVERSION_EXPORT_MAX_ROWS} paid jobs in these dates. Pick fewer days.`);
    await this.audit.record({ action: "CREATE", entity: "conversion_export", entityId: principal.userId, after: { platform: query.platform, from: query.from, to: query.to, rows: rows.length } });
    return rows.map((r) => ConversionRow.parse({ clickId: r.clickId, convertedAt: r.at.toISOString(), valueMinor: r.valueMinor, currency: "PHP", jobReference: r.jobReference }));
  }
}
