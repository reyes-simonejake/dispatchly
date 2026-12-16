import { Injectable } from "@nestjs/common";
import { REFERENCE_AVAILABILITY_DAYS, ReferenceData, WidgetCatalogue } from "@dispatchly/shared";
import type { Principal } from "../auth/principal.js";
import { ProblemException } from "../common/problem-details.js";
import { DbContextService, type Tx } from "../db/db-context.service.js";

const unknownWidget = () => new ProblemException({ type: "about:blank", title: "Not Found", status: 404, detail: "This booking form is not available.", code: "not_found" });

const byName = [{ name: "asc" as const }, { id: "asc" as const }];
const NAMED = { id: true, name: true } as const;

/** Read-only lists of names: for signed-in screens and for the public booking form. */
@Injectable()
export class ReferenceService {
  constructor(private readonly db: DbContextService) {}

  /** Inside the request transaction: RLS limits cities to the caller's; people are filtered here to match. */
  async forPrincipal(principal: Principal, now: Date = new Date()): Promise<ReferenceData> {
    const tx = this.db.tx;
    const { companyId, userId, role } = principal;
    const cityIds = [...principal.cityIds];
    const scope = role === "STAFF" ? { id: userId } : role === "ADMIN" ? {} : { cities: { some: { cityId: { in: cityIds } } } };
    const [cities, services, people] = await Promise.all([
      tx.city.findMany({ where: { companyId, active: true, ...(role === "ADMIN" ? {} : { id: { in: cityIds } }) }, orderBy: byName, take: 200, select: NAMED }),
      this.services(tx, companyId),
      tx.user.findMany({
        where: { companyId, active: true, deletedAt: null, role: { in: ["STAFF", "CITY_MANAGER"] }, ...scope },
        orderBy: byName,
        take: 1000,
        select: { ...NAMED, role: true, cities: { select: { cityId: true } }, services: { select: { serviceId: true } } },
      }),
    ]);
    const windows = await this.workingWindows(tx, people.map((p) => p.id), now);
    return ReferenceData.parse({
      cities,
      services,
      people: people.map((p) => ({ id: p.id, name: p.name, role: p.role, cityIds: p.cities.map((c) => c.cityId), serviceIds: p.services.map((s) => s.serviceId), workingWindows: windows.get(p.id) ?? [] })),
    });
  }

  /** One query: each person's availability windows overlapping the next REFERENCE_AVAILABILITY_DAYS days, soonest first, at most 60 each. */
  private async workingWindows(tx: Tx, userIds: string[], now: Date): Promise<Map<string, Array<{ startsAt: string; endsAt: string }>>> {
    const out = new Map<string, Array<{ startsAt: string; endsAt: string }>>();
    if (userIds.length === 0) return out;
    const until = new Date(now.getTime() + REFERENCE_AVAILABILITY_DAYS * 86_400_000);
    const rows = await tx.availabilityWindow.findMany({
      where: { userId: { in: userIds }, endsAt: { gt: now }, startsAt: { lt: until } },
      orderBy: [{ startsAt: "asc" }, { id: "asc" }],
      take: 20_000,
      select: { userId: true, startsAt: true, endsAt: true },
    });
    for (const r of rows) {
      const list = out.get(r.userId) ?? [];
      if (list.length < 60) list.push({ startsAt: r.startsAt.toISOString(), endsAt: r.endsAt.toISOString() });
      out.set(r.userId, list);
    }
    return out;
  }

  /** No session: the company comes only from the widget key, through the SECURITY DEFINER lookup. */
  async forWidget(widgetKey: string): Promise<WidgetCatalogue> {
    const companyId = await this.db.runPreSession(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string | null }>>`SELECT app_company_by_widget_key(${widgetKey}) AS id`;
      return rows[0]?.id ?? null;
    });
    if (!companyId) throw unknownWidget();
    return this.db.runAsSystem(companyId, async (tx) => {
      const [company, cities, services] = await Promise.all([
        tx.company.findFirst({ where: { id: companyId }, select: { name: true } }),
        tx.city.findMany({ where: { companyId, active: true }, orderBy: byName, take: 200, select: NAMED }),
        this.services(tx, companyId),
      ]);
      if (!company) throw unknownWidget();
      return WidgetCatalogue.parse({ companyName: company.name, cities, services });
    });
  }

  private services(tx: Tx, companyId: string) {
    return tx.service.findMany({ where: { companyId, active: true }, orderBy: byName, take: 200, select: NAMED });
  }
}
