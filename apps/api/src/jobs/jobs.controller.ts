import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOkResponse, ApiResponse, ApiTags } from "@nestjs/swagger";
import { AssignCrewInput, CancelJobInput, JobDetail, JobListQuery, JobSummary, JobTransitionInput, paged, ReassignJobInput, ReopenJobInput, RescheduleJobInput, ScheduleConflictProblem, Uuid } from "@dispatchly/shared";
import { CurrentPrincipal, Roles } from "../auth/decorators.js";
import type { Principal } from "../auth/principal.js";
import { Audited } from "../common/audited.js";
import { problemResponse, zodToOpenApi } from "../common/openapi.js";
import { JobsService } from "./jobs.service.js";

const conflict = {
  description: "`schedule_conflict`: the person is busy, on leave or off shift. The body lists `conflicts` and `overrideAllowed`; repeat the SAME request with `override: { reason }` to record a manager override.",
  content: { "application/problem+json": { schema: zodToOpenApi(ScheduleConflictProblem) } },
};

/**
 * Jobs for managers and admins (calendar, board, detail). City scoping: RLS hides other cities' jobs, so an id from another city is a 404.
 * STAFF and SUBCONTRACTOR use /crew/jobs instead: they see only their own jobs, without any pricing or other crew.
 */
@ApiTags("jobs")
@ApiBearerAuth()
@Roles("ADMIN", "CITY_MANAGER")
@Controller("jobs")
export class JobsController {
  constructor(private readonly jobs: JobsService) {}

  @Get()
  @ApiOkResponse({ description: "Jobs starting in the window, soonest first. `priceMinor` is the accepted quote total.", schema: zodToOpenApi(paged(JobSummary)) })
  list(@Query({ schema: JobListQuery }) query: JobListQuery) {
    return this.jobs.list(query);
  }

  @Get(":id")
  @ApiOkResponse({ description: "The job with checklist, photos (metadata), status history and overrides used.", schema: zodToOpenApi(JobDetail) })
  @ApiResponse({ status: 404, ...problemResponse("No such job in your scope.") })
  get(@Param("id", { schema: Uuid }) id: string, @CurrentPrincipal() principal: Principal) {
    return this.jobs.get(id, principal);
  }

  @Audited({ entity: "job_assignment", action: "CREATE" })
  @Post(":id/assignments")
  @HttpCode(200)
  @ApiOkResponse({ description: "The job with the person added.", schema: zodToOpenApi(JobDetail) })
  @ApiResponse({ status: 404, ...problemResponse("No such job in your scope.") })
  @ApiResponse({ status: 409, ...conflict })
  @ApiResponse({ status: 422, ...problemResponse("`crew_not_eligible`.") })
  assign(@Param("id", { schema: Uuid }) id: string, @Body({ schema: AssignCrewInput }) body: AssignCrewInput, @CurrentPrincipal() principal: Principal) {
    return this.jobs.assign(id, body, principal);
  }

  /** Drag between lanes: swap one person for another at the same time. Only the new person is checked. */
  @Audited({ entity: "job_assignment", action: "UPDATE" })
  @Post(":id/reassign")
  @HttpCode(200)
  @ApiOkResponse({ description: "The job with the new person in place of the old one (lead flag carried over).", schema: zodToOpenApi(JobDetail) })
  @ApiResponse({ status: 404, ...problemResponse("No such job in your scope.") })
  @ApiResponse({ status: 409, ...conflict })
  @ApiResponse({ status: 422, ...problemResponse("`crew_not_eligible`, or `reassign_invalid` (the old person is not on the job, or the new one already is).") })
  reassign(@Param("id", { schema: Uuid }) id: string, @Body({ schema: ReassignJobInput }) body: ReassignJobInput, @CurrentPrincipal() principal: Principal) {
    return this.jobs.reassign(id, body, principal);
  }

  @Audited({ entity: "job_assignment", action: "DELETE" })
  @Delete(":id/assignments/:userId")
  @ApiOkResponse({ description: "The job without that person.", schema: zodToOpenApi(JobDetail) })
  @ApiResponse({ status: 404, ...problemResponse("No such job or person on it.") })
  unassign(@Param("id", { schema: Uuid }) id: string, @Param("userId", { schema: Uuid }) userId: string, @CurrentPrincipal() principal: Principal) {
    return this.jobs.unassign(id, userId, principal);
  }

  /** Drag on the calendar: a new time for a job that has not started. Everyone on it is re-checked. */
  @Audited({ entity: "job", action: "UPDATE" })
  @Post(":id/reschedule")
  @HttpCode(200)
  @ApiOkResponse({ description: "The moved job.", schema: zodToOpenApi(JobDetail) })
  @ApiResponse({ status: 409, ...conflict })
  @ApiResponse({ status: 422, ...problemResponse("`invalid_slot`.") })
  reschedule(@Param("id", { schema: Uuid }) id: string, @Body({ schema: RescheduleJobInput }) body: RescheduleJobInput, @CurrentPrincipal() principal: Principal) {
    return this.jobs.reschedule(id, body, principal);
  }

  /** One step forward on a manager's behalf. DONE needs every required checklist item ticked. */
  @Audited({ entity: "job", action: "UPDATE" })
  @Post(":id/transition")
  @HttpCode(200)
  @ApiOkResponse({ description: "The job in its new state.", schema: zodToOpenApi(JobDetail) })
  @ApiResponse({ status: 409, ...problemResponse("`job_invalid_transition`, `job_closed`, `job_checklist_incomplete` or `job_checklist_missing`.") })
  transition(@Param("id", { schema: Uuid }) id: string, @Body({ schema: JobTransitionInput }) body: JobTransitionInput, @CurrentPrincipal() principal: Principal) {
    return this.jobs.transition(id, body, principal);
  }

  @Audited({ entity: "job", action: "UPDATE" })
  @Post(":id/cancel")
  @HttpCode(200)
  @ApiOkResponse({ description: "The cancelled job. Its slot is free again.", schema: zodToOpenApi(JobDetail) })
  @ApiResponse({ status: 409, ...problemResponse("`job_invalid_transition` or `job_closed`.") })
  cancel(@Param("id", { schema: Uuid }) id: string, @Body({ schema: CancelJobInput }) body: CancelJobInput, @CurrentPrincipal() principal: Principal) {
    return this.jobs.cancel(id, body, principal);
  }

  /** Managers only: a finished job goes back to in progress, with a reason (kept in the audit row with the old finish time). */
  @Audited({ entity: "job", action: "UPDATE" })
  @Post(":id/reopen")
  @HttpCode(200)
  @ApiOkResponse({ description: "The reopened job.", schema: zodToOpenApi(JobDetail) })
  @ApiResponse({ status: 409, ...problemResponse("`job_invalid_transition` (only a DONE job can be reopened), `job_closed`, or `schedule_conflict` (the crew is now busy, on leave or off shift; managers repeat the SAME request with `override: { reason }` to reopen anyway).") })
  reopen(@Param("id", { schema: Uuid }) id: string, @Body({ schema: ReopenJobInput }) body: ReopenJobInput, @CurrentPrincipal() principal: Principal) {
    return this.jobs.reopen(id, body, principal);
  }
}
