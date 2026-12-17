import { Injectable } from "@nestjs/common";
import type { AssignCrewInput, CancelJobInput, JobDetail, JobListQuery, JobStatus, JobSummary, JobTransitionInput, Paged, ReassignJobInput, ReopenJobInput, RescheduleJobInput, ScheduleOverrideInput } from "@dispatchly/shared";
import type { Prisma } from "@prisma/client";
import type { Principal } from "../auth/principal.js";
import { ProblemException } from "../common/problem-details.js";
import { AuditService } from "../db/audit.service.js";
import { DbContextService, type Tx } from "../db/db-context.service.js";
import { ScheduleGuard } from "../scheduling/schedule-guard.js";
import { slotProblem } from "../scheduling/slots.js";
import { loadManagerJob } from "./job-loader.js";
import { toJobSummary } from "./job-mapper.js";
import { judgeReopen, judgeTransition, requiredRemaining } from "./job-state.js";

export const problem = (status: number, title: string, code: string, detail: string) => new ProblemException({ type: "about:blank", title, status, detail, code });
export const jobNotFound = () => problem(404, "Not Found", "not_found", "The job does not exist or you cannot access it.");

const CLOSED: readonly JobStatus[] = ["DONE", "PAID", "CANCELLED"];

/**
 * Moves one job one step (the single place that changes a job's status, used by managers and by crew). The pure state machine answers first,
 * with a clear error code; the database trigger is still the last word. Crew send only `status`: the database stamps startedAt, completedAt and
 * onSiteMinutes from its own clock.
 */
export async function moveJob(
  tx: Tx,
  audit: AuditService,
  jobId: string,
  to: JobStatus,
  principal: Principal,
  extra: { cancelReason?: string; reopenReason?: string; schedule?: { guard: ScheduleGuard; override?: ScheduleOverrideInput | undefined } } = {},
): Promise<{ from: JobStatus }> {
  const job = await tx.job.findFirst({
    where: { id: jobId, deletedAt: null },
    select: {
      id: true, status: true, cityId: true, completedAt: true, onSiteMinutes: true, scheduledStart: true, scheduledEnd: true,
      checklist: { select: { required: true, done: true } },
      assignments: { select: { userId: true, user: { select: { name: true } } } },
    },
  });
  if (!job) throw jobNotFound();
  const verdict = judgeTransition(job.status, to, principal.role);
  if (!verdict.ok) throw problem(verdict.status, verdict.status === 403 ? "Forbidden" : "Conflict", verdict.code, verdict.detail);
  if (to === "DONE") {
    const open = requiredRemaining(job.checklist);
    if (open > 0) throw problem(409, "Conflict", "job_checklist_incomplete", `${open} required checklist ${open === 1 ? "item is" : "items are"} still open.`);
  }
  const reopening = job.status === "DONE" && to === "IN_PROGRESS";
  if (reopening && !extra.reopenReason) throw problem(400, "Bad Request", "validation_failed", "Say why the job is reopened.");
  const reason = reopening ? extra.reopenReason : extra.cancelReason;
  const data: Prisma.JobUpdateManyMutationInput = { status: to, ...(to === "CANCELLED" ? { cancelReason: extra.cancelReason ?? null } : {}) };
  const change = async () => {
    const moved = await tx.job.updateMany({ where: { id: jobId, status: job.status }, data });
    if (moved.count === 0) throw problem(409, "Conflict", "job_invalid_transition", "The job changed while you were working. Reload it.");
  };
  // A reopen puts the crew back on the calendar: the same clash check as booking. 409 `schedule_conflict` unless a manager gives a reason.
  let overridden = false;
  if (reopening && extra.schedule) {
    const { overrideIds } = await extra.schedule.guard.run({
      tx,
      role: principal.role,
      jobId,
      cityId: job.cityId,
      start: job.scheduledStart,
      end: job.scheduledEnd,
      people: job.assignments.map((a) => ({ userId: a.userId, name: a.user.name })),
      override: extra.schedule.override,
      excludeJobId: jobId,
      statement: change,
    });
    overridden = overrideIds.length > 0;
  } else {
    await change();
  }
  await audit.record({
    action: overridden ? "OVERRIDE" : "UPDATE",
    entity: "job",
    entityId: jobId,
    cityId: job.cityId,
    // A reopen clears completedAt and onSiteMinutes in the database: keep the old values here so the pay basis has a history (SEC-35).
    before: reopening ? { status: job.status, completedAt: job.completedAt?.toISOString() ?? null, onSiteMinutes: job.onSiteMinutes } : { status: job.status },
    after: overridden ? { status: to, overridden: true, overrideReason: extra.schedule?.override?.reason } : { status: to },
    ...(reason ? { reason } : {}),
  });
  return { from: job.status };
}

/** Managers and admins: the calendar, the board and the job detail. Crew use CrewService (no pricing, no other crews). */
@Injectable()
export class JobsService {
  constructor(
    private readonly db: DbContextService,
    private readonly audit: AuditService,
    private readonly guard: ScheduleGuard,
  ) {}

  async list(query: JobListQuery): Promise<Paged<JobSummary>> {
    const where: Prisma.JobWhereInput = {
      deletedAt: null,
      ...(query.cityId ? { cityId: query.cityId } : {}),
      ...(query.status ? { status: { in: query.status } } : {}),
      ...(query.assigneeId ? { assignments: { some: { userId: query.assigneeId } } } : {}),
      ...(query.from || query.to ? { scheduledStart: { ...(query.from ? { gte: new Date(query.from) } : {}), ...(query.to ? { lt: new Date(query.to) } : {}) } } : {}),
    };
    const tx = this.db.tx;
    const [rows, total] = await Promise.all([
      tx.job.findMany({
        where,
        orderBy: [{ scheduledStart: "asc" }, { id: "asc" }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        select: {
          id: true, reference: true, status: true, cityId: true, serviceId: true, customerId: true, scheduledStart: true, scheduledEnd: true,
          service: { select: { name: true } },
          customer: { select: { id: true, name: true } },
          address: { select: { line1: true, postcode: true } },
          assignments: { select: { userId: true, isLead: true, user: { select: { name: true, role: true } } }, orderBy: [{ isLead: "desc" }, { createdAt: "asc" }] },
          checklist: { select: { required: true, done: true } },
          booking: { select: { id: true, quote: { select: { id: true, totalMinor: true } } } },
        },
      }),
      tx.job.count({ where }),
    ]);
    return { items: rows.map((r) => toJobSummary(r as never)), total };
  }

  async get(id: string, principal: Principal): Promise<JobDetail> {
    return this.load(this.db.tx, id, principal);
  }

  private async load(tx: Tx, id: string, principal: Principal): Promise<JobDetail> {
    const job = await loadManagerJob(tx, id, principal.userId);
    if (!job) throw jobNotFound();
    return job;
  }

  /** Puts one person on a job. A conflict is a 409 `schedule_conflict`; repeat with `override.reason` to record a manager override and book anyway. */
  async assign(jobId: string, input: AssignCrewInput, principal: Principal): Promise<JobDetail> {
    const tx = this.db.tx;
    const job = await tx.job.findFirst({ where: { id: jobId, deletedAt: null }, select: { id: true, companyId: true, cityId: true, serviceId: true, status: true, scheduledStart: true, scheduledEnd: true } });
    if (!job) throw jobNotFound();
    if (CLOSED.includes(job.status)) throw problem(409, "Conflict", "job_closed", "This job is finished or cancelled. Nobody can be added.");
    const person = await eligibleCrew(tx, input.userId, job.cityId, job.serviceId);
    if (!person) throw problem(422, "Unprocessable Content", "crew_not_eligible", "That person is not active crew for this city and service.");
    if (await tx.jobAssignment.findFirst({ where: { jobId, userId: input.userId }, select: { id: true } })) {
      throw problem(409, "Conflict", "already_assigned", "That person is already on this job.");
    }
    const { value, overrideIds } = await this.guard.run({
      tx,
      role: principal.role,
      jobId,
      cityId: job.cityId,
      start: job.scheduledStart,
      end: job.scheduledEnd,
      people: [{ userId: person.id, name: person.name }],
      override: input.override,
      statement: () => tx.jobAssignment.create({ data: { companyId: job.companyId, cityId: job.cityId, jobId, userId: person.id, isLead: input.isLead }, select: { id: true } }),
    });
    if (input.isLead) await tx.jobAssignment.updateMany({ where: { jobId, userId: { not: person.id } }, data: { isLead: false } });
    await this.audit.record({
      action: overrideIds.length ? "OVERRIDE" : "CREATE",
      entity: "job_assignment",
      entityId: value.id,
      cityId: job.cityId,
      after: { jobId, userId: person.id, isLead: input.isLead, overridden: overrideIds.length > 0 },
      ...(input.override ? { reason: input.override.reason } : {}),
    });
    return this.load(tx, jobId, principal);
  }

  /**
   * One call for the calendar drag between lanes: `fromUserId` leaves, `toUserId` joins at the SAME time (and takes the lead flag). Only the
   * new person is checked and needs an override; the others on the job are untouched. Everything runs in the request transaction, so a
   * refusal leaves the job exactly as it was.
   */
  async reassign(jobId: string, input: ReassignJobInput, principal: Principal): Promise<JobDetail> {
    const tx = this.db.tx;
    const job = await tx.job.findFirst({
      where: { id: jobId, deletedAt: null },
      select: { id: true, companyId: true, cityId: true, serviceId: true, status: true, scheduledStart: true, scheduledEnd: true, assignments: { select: { id: true, userId: true, isLead: true } } },
    });
    if (!job) throw jobNotFound();
    if (CLOSED.includes(job.status)) throw problem(409, "Conflict", "job_closed", "This job is finished or cancelled. Nobody can be moved.");
    const leaving = job.assignments.find((a) => a.userId === input.fromUserId);
    if (!leaving) throw problem(422, "Unprocessable Content", "reassign_invalid", "That person is not on this job.");
    if (job.assignments.some((a) => a.userId === input.toUserId)) throw problem(422, "Unprocessable Content", "reassign_invalid", "That person is already on this job.");
    const person = await eligibleCrew(tx, input.toUserId, job.cityId, job.serviceId);
    if (!person) throw problem(422, "Unprocessable Content", "crew_not_eligible", "That person is not active crew for this city and service.");
    const { value, overrideIds } = await this.guard.run({
      tx,
      role: principal.role,
      jobId,
      cityId: job.cityId,
      start: job.scheduledStart,
      end: job.scheduledEnd,
      people: [{ userId: person.id, name: person.name }],
      override: input.override,
      statement: async () => {
        await tx.jobAssignment.deleteMany({ where: { id: leaving.id } });
        return tx.jobAssignment.create({ data: { companyId: job.companyId, cityId: job.cityId, jobId, userId: person.id, isLead: leaving.isLead }, select: { id: true } });
      },
    });
    await this.audit.record({
      action: overrideIds.length ? "OVERRIDE" : "UPDATE",
      entity: "job_assignment",
      entityId: value.id,
      cityId: job.cityId,
      before: { jobId, userId: input.fromUserId, isLead: leaving.isLead },
      after: { jobId, userId: person.id, isLead: leaving.isLead, overridden: overrideIds.length > 0 },
      ...(input.override ? { reason: input.override.reason } : {}),
    });
    return this.load(tx, jobId, principal);
  }

  async unassign(jobId: string, userId: string, principal: Principal): Promise<JobDetail> {
    const tx = this.db.tx;
    const job = await tx.job.findFirst({ where: { id: jobId, deletedAt: null }, select: { id: true, cityId: true, status: true } });
    if (!job) throw jobNotFound();
    if (CLOSED.includes(job.status)) throw problem(409, "Conflict", "job_closed", "This job is finished or cancelled.");
    const mine = await tx.jobAssignment.findFirst({ where: { jobId, userId }, select: { id: true } });
    if (!mine) throw problem(404, "Not Found", "not_found", "That person is not on this job.");
    await tx.jobAssignment.deleteMany({ where: { id: mine.id } });
    await this.audit.record({ action: "DELETE", entity: "job_assignment", entityId: mine.id, cityId: job.cityId, before: { jobId, userId } });
    return this.load(tx, jobId, principal);
  }

  /** Moves a job that has not started. Everyone on it is checked in the new window; conflicts work like `assign`. */
  async reschedule(jobId: string, input: RescheduleJobInput, principal: Principal): Promise<JobDetail> {
    const tx = this.db.tx;
    const start = new Date(input.startsAt);
    const end = new Date(input.endsAt);
    if (slotProblem(start, end)) throw problem(422, "Unprocessable Content", "invalid_slot", "The end must be after the start, within 12 hours.");
    const job = await tx.job.findFirst({
      where: { id: jobId, deletedAt: null },
      select: { id: true, cityId: true, status: true, scheduledStart: true, scheduledEnd: true, assignments: { select: { userId: true, user: { select: { name: true } } } } },
    });
    if (!job) throw jobNotFound();
    if (job.status !== "SCHEDULED") throw problem(409, "Conflict", "job_invalid_transition", "Only a job that has not started can be moved.");
    const { overrideIds } = await this.guard.run({
      tx,
      role: principal.role,
      jobId,
      cityId: job.cityId,
      start,
      end,
      people: job.assignments.map((a) => ({ userId: a.userId, name: a.user.name })),
      override: input.override,
      excludeJobId: jobId,
      statement: () => tx.job.update({ where: { id: jobId }, data: { scheduledStart: start, scheduledEnd: end }, select: { id: true } }),
    });
    await this.audit.record({
      action: overrideIds.length ? "OVERRIDE" : "UPDATE",
      entity: "job",
      entityId: jobId,
      cityId: job.cityId,
      before: { scheduledStart: job.scheduledStart.toISOString(), scheduledEnd: job.scheduledEnd.toISOString() },
      after: { scheduledStart: start.toISOString(), scheduledEnd: end.toISOString(), overridden: overrideIds.length > 0 },
      ...(input.override ? { reason: input.override.reason } : {}),
    });
    return this.load(tx, jobId, principal);
  }

  /** Start or finish on a manager's behalf (the board). One step at a time; DONE needs every required checklist item ticked. */
  async transition(jobId: string, input: JobTransitionInput, principal: Principal): Promise<JobDetail> {
    await moveJob(this.db.tx, this.audit, jobId, input.to, principal);
    return this.load(this.db.tx, jobId, principal);
  }

  async cancel(jobId: string, input: CancelJobInput, principal: Principal): Promise<JobDetail> {
    await moveJob(this.db.tx, this.audit, jobId, "CANCELLED", principal, { cancelReason: input.reason });
    return this.load(this.db.tx, jobId, principal);
  }

  /**
   * Managers only: DONE back to IN_PROGRESS, with a reason. The database clears the finish time and on-site minutes; the audit row keeps them.
   * Any other status is refused first (a reopen must never start a SCHEDULED job). If the crew is now busy, on leave or off shift: 409
   * `schedule_conflict`; repeat with `override.reason` to reopen anyway (audited as OVERRIDE, with both reasons).
   */
  async reopen(jobId: string, input: ReopenJobInput, principal: Principal): Promise<JobDetail> {
    const job = await this.db.tx.job.findFirst({ where: { id: jobId, deletedAt: null }, select: { status: true } });
    if (!job) throw jobNotFound();
    const verdict = judgeReopen(job.status, principal.role);
    if (!verdict.ok) throw problem(verdict.status, verdict.status === 403 ? "Forbidden" : "Conflict", verdict.code, verdict.detail);
    await moveJob(this.db.tx, this.audit, jobId, "IN_PROGRESS", principal, { reopenReason: input.reason, schedule: { guard: this.guard, override: input.override } });
    return this.load(this.db.tx, jobId, principal);
  }
}

/** Is this person active STAFF or SUBCONTRACTOR in the city and offering the service? Null when not (or not visible to the caller). */
export async function eligibleCrew(tx: Tx, userId: string, cityId: string, serviceId: string): Promise<{ id: string; name: string } | null> {
  return tx.user.findFirst({
    where: { id: userId, active: true, deletedAt: null, role: { in: ["STAFF", "SUBCONTRACTOR"] }, cities: { some: { cityId } }, services: { some: { serviceId } } },
    select: { id: true, name: true },
  });
}
