import { Injectable } from "@nestjs/common";
import type { CrewJobDetail, CrewJobsQuery, CrewJobView, JobNotesInput, TickChecklistInput } from "@dispatchly/shared";
import type { Principal } from "../auth/principal.js";
import { AuditService } from "../db/audit.service.js";
import { DbContextService, type Tx } from "../db/db-context.service.js";
import { localParts, zonedToUtc } from "../routing/working-hours.js";
import { CREW_JOB_SELECT, toCrewJob, toCrewJobDetail } from "./job-mapper.js";
import { jobNotFound, moveJob, problem } from "./jobs.service.js";

const DEFAULT_TZ = "Asia/Manila";

/** Pure. The UTC window [start, end) of the local calendar day containing `now` in `timeZone`. */
export function dayWindow(now: Date, timeZone: string): { from: Date; to: Date } {
  const p = localParts(now, timeZone);
  const from = zonedToUtc(p.year, p.month, p.day, 0, timeZone);
  // Next local midnight via a noon-anchored date, so a DST change never makes a day 23 or 25 hours wrong.
  const next = new Date(Date.UTC(p.year, p.month - 1, p.day + 1, 12));
  return { from, to: zonedToUtc(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), 0, timeZone) };
}

/**
 * The crew view for STAFF and SUBCONTRACTOR: only the caller's own jobs (RLS: jobs_field_read joins job_assignments, and an assignment row is
 * visible only to its own person). Loaded with an explicit SELECT (see CREW_JOB_SELECT): no customer, quote, price, payout or other crew
 * member is ever read, so none can be returned. Times of start and finish come from the database clock.
 */
@Injectable()
export class CrewService {
  constructor(
    private readonly db: DbContextService,
    private readonly audit: AuditService,
  ) {}

  async today(principal: Principal, now: Date = new Date()): Promise<CrewJobView[]> {
    const tx = this.db.tx;
    const city = principal.cityIds[0] ? await tx.city.findFirst({ where: { id: principal.cityIds[0] }, select: { timezone: true } }) : null;
    const { from, to } = dayWindow(now, city?.timezone ?? DEFAULT_TZ);
    return this.window(tx, from, to);
  }

  async range(query: CrewJobsQuery, principal: Principal, now: Date = new Date()): Promise<CrewJobView[]> {
    if (!query.from && !query.to) return this.today(principal, now);
    const from = query.from ? new Date(query.from) : new Date(now.getTime() - 24 * 3_600_000);
    const to = query.to ? new Date(query.to) : new Date(from.getTime() + 14 * 86_400_000);
    if (to.getTime() <= from.getTime() || to.getTime() - from.getTime() > 31 * 86_400_000) {
      throw problem(422, "Unprocessable Content", "invalid_range", "Ask for at most 31 days, with the end after the start.");
    }
    return this.window(this.db.tx, from, to);
  }

  private async window(t: Tx, from: Date, to: Date): Promise<CrewJobView[]> {
    const rows = await t.job.findMany({ where: { deletedAt: null, scheduledStart: { gte: from, lt: to } }, select: CREW_JOB_SELECT, orderBy: [{ scheduledStart: "asc" }, { id: "asc" }], take: 100 });
    return rows.map(toCrewJob);
  }

  async get(jobId: string, principal: Principal): Promise<CrewJobDetail> {
    return this.load(this.db.tx, jobId, principal);
  }

  private async load(t: Tx, jobId: string, principal: Principal): Promise<CrewJobDetail> {
    const row = await t.job.findFirst({ where: { id: jobId, deletedAt: null }, select: CREW_JOB_SELECT });
    if (!row) throw jobNotFound();
    return toCrewJobDetail(row, principal.userId);
  }

  async start(jobId: string, principal: Principal): Promise<CrewJobDetail> {
    await moveJob(this.db.tx, this.audit, jobId, "IN_PROGRESS", principal);
    return this.load(this.db.tx, jobId, principal);
  }

  /** Finish: every REQUIRED checklist item must be ticked (409 `job_checklist_incomplete`). The database stamps the finish time and the on-site minutes. */
  async finish(jobId: string, principal: Principal): Promise<CrewJobDetail> {
    await moveJob(this.db.tx, this.audit, jobId, "DONE", principal);
    return this.load(this.db.tx, jobId, principal);
  }

  async tick(jobId: string, itemId: string, input: TickChecklistInput, principal: Principal, now: Date = new Date()): Promise<CrewJobDetail> {
    const t = this.db.tx;
    const job = await t.job.findFirst({ where: { id: jobId, deletedAt: null }, select: { id: true, cityId: true, status: true } });
    if (!job) throw jobNotFound();
    if (job.status !== "SCHEDULED" && job.status !== "IN_PROGRESS") throw problem(409, "Conflict", "job_closed", "This job is finished or cancelled; the checklist is closed.");
    const moved = await t.checklistItem.updateMany({
      where: { id: itemId, jobId },
      data: input.done ? { done: true, doneAt: now, doneById: principal.userId } : { done: false, doneAt: null, doneById: null },
    });
    if (moved.count === 0) throw problem(404, "Not Found", "not_found", "That checklist item does not exist on this job.");
    await this.audit.record({ action: "UPDATE", entity: "checklist_item", entityId: itemId, cityId: job.cityId, after: { done: input.done } });
    return this.load(t, jobId, principal);
  }

  async setNotes(jobId: string, input: JobNotesInput, principal: Principal): Promise<CrewJobDetail> {
    const t = this.db.tx;
    const job = await t.job.findFirst({ where: { id: jobId, deletedAt: null }, select: { id: true, cityId: true, status: true } });
    if (!job) throw jobNotFound();
    if (job.status === "CANCELLED" || job.status === "PAID") throw problem(409, "Conflict", "job_closed", "This job is closed.");
    await t.job.updateMany({ where: { id: jobId }, data: { notes: input.notes === "" ? null : input.notes } });
    // The note text is not copied into the audit row (it can hold a customer's details); the fact of the change is.
    await this.audit.record({ action: "UPDATE", entity: "job_notes", entityId: jobId, cityId: job.cityId, after: { length: input.notes.length } });
    return this.load(t, jobId, principal);
  }
}
