import { Injectable } from "@nestjs/common";
import type { CrewSuggestion, CrewSuggestionQuery, ScheduleCheckKind, ScheduleCheckResult, ScheduleConflict, ScheduleCheckQuery } from "@dispatchly/shared";
import { ProblemException } from "../common/problem-details.js";
import { DbContextService } from "../db/db-context.service.js";
import { type CrewCandidate, toSuggestions } from "./crew-ranking.js";
import { ScheduleGuard } from "./schedule-guard.js";

const problem = (status: number, title: string, code: string, detail: string) => new ProblemException({ type: "about:blank", title, status, detail, code });

interface SuggestionRow {
  userId: string;
  name: string;
  role: "STAFF" | "SUBCONTRACTOR";
  isFree: boolean;
  conflicts: string[] | null;
  distanceKm: number | null;
  rating: { toString(): string } | number | string | null;
  ratingCount: number | null;
  jobsThatDay: number | null;
}

/** Pure. A database row (numeric arrives as Decimal) to the ranking's candidate. */
export function toCandidate(r: SuggestionRow): CrewCandidate {
  return {
    userId: r.userId,
    name: r.name,
    role: r.role,
    isFree: r.isFree,
    conflicts: (r.conflicts ?? []) as ScheduleCheckKind[],
    distanceKm: r.distanceKm === null ? null : Number(r.distanceKm),
    rating: r.rating === null ? null : Number(r.rating.toString()),
    ratingCount: Number(r.ratingCount ?? 0),
    jobsThatDay: Number(r.jobsThatDay ?? 0),
  };
}

/** Advisory scheduling reads for managers: who is free, and who should take a slot. Nothing here changes data. */
@Injectable()
export class SchedulingService {
  constructor(
    private readonly db: DbContextService,
    private readonly guard: ScheduleGuard,
  ) {}

  async check(q: ScheduleCheckQuery): Promise<ScheduleCheckResult> {
    const tx = this.db.tx;
    const start = new Date(q.startsAt);
    const end = new Date(q.endsAt);
    const city = await tx.city.findFirst({ where: { id: q.cityId }, select: { travelBufferMin: true } });
    if (!city) throw problem(404, "Not Found", "not_found", "The city does not exist or you cannot access it.");
    const people = await tx.user.findMany({ where: { id: { in: q.userIds }, deletedAt: null, role: { in: ["STAFF", "SUBCONTRACTOR"] } }, select: { id: true, name: true } });
    if (people.length !== new Set(q.userIds).size) throw problem(422, "Unprocessable Content", "crew_not_eligible", "One of those people is not crew you can schedule.");
    const conflicts: ScheduleConflict[] = [];
    const free: string[] = [];
    for (const p of people) {
      const rows = await this.guard.check(tx, p.id, q.cityId, start, end, q.excludeJobId);
      if (rows.length === 0) free.push(p.id);
      for (const c of rows) conflicts.push({ userId: p.id, userName: p.name, kind: c.kind, refId: c.refId, startsAt: c.startsAt.toISOString(), endsAt: c.endsAt.toISOString() });
    }
    let outsideServiceArea: boolean | null = null;
    if (q.serviceId && q.postcode) {
      const rows = await tx.$queryRaw<Array<{ ok: boolean }>>`SELECT app_in_service_area(${q.cityId}::uuid, ${q.serviceId}::uuid, ${q.postcode}) AS ok`;
      outsideServiceArea = rows[0]?.ok === false;
    }
    return { free, conflicts, outsideServiceArea, travelBufferMin: city.travelBufferMin };
  }

  /** Free people first, then nearest, best rated, fewest jobs that day. Busy people stay in the list, after the free ones, with the reason. */
  async crewSuggestions(q: CrewSuggestionQuery): Promise<CrewSuggestion[]> {
    const rows = await this.db.tx.$queryRaw<SuggestionRow[]>`
      SELECT "userId", "name", "role", "isFree", "conflicts", "distanceKm", "rating", "ratingCount", "jobsThatDay"
        FROM app_crew_suggestion(${q.cityId}::uuid, ${q.serviceId}::uuid, ${new Date(q.startsAt)}::timestamptz, ${new Date(q.endsAt)}::timestamptz,
                                 ${q.addressId ?? null}::uuid, ${q.excludeJobId ?? null}::uuid, ${q.limit}::int)`;
    return toSuggestions(rows.map(toCandidate), q.limit);
  }
}
