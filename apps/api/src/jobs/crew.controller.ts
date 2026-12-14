import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOkResponse, ApiResponse, ApiTags } from "@nestjs/swagger";
import { CrewJobDetail, CrewJobsQuery, CrewJobView, JobNotesInput, TickChecklistInput, Uuid } from "@dispatchly/shared";
import { z } from "zod";
import { CurrentPrincipal, Roles } from "../auth/decorators.js";
import type { Principal } from "../auth/principal.js";
import { Audited } from "../common/audited.js";
import { problemResponse, zodToOpenApi } from "../common/openapi.js";
import { CrewService } from "./crew.service.js";

/**
 * The phone view for the people doing the work (STAFF and SUBCONTRACTOR). Only the caller's OWN jobs (RLS plus an explicit read that never
 * touches customer, quote, price, payout or other crew), so a job that is not theirs is a 404. No money field exists in these responses
 * (the schema is strict and fails closed). Start and finish times come from the database clock, not the phone.
 */
@ApiTags("crew")
@ApiBearerAuth()
@Roles("STAFF", "SUBCONTRACTOR")
@Controller("crew/jobs")
export class CrewController {
  constructor(private readonly crew: CrewService) {}

  @Get("today")
  @ApiOkResponse({ description: "Today's jobs for the signed-in person, in the city's time zone, soonest first.", schema: zodToOpenApi(z.array(CrewJobView)) })
  today(@CurrentPrincipal() principal: Principal) {
    return this.crew.today(principal);
  }

  @Get()
  @ApiOkResponse({ description: "Own jobs starting in a window (at most 31 days; default today).", schema: zodToOpenApi(z.array(CrewJobView)) })
  @ApiResponse({ status: 422, ...problemResponse("`invalid_range`.") })
  range(@Query({ schema: CrewJobsQuery }) query: CrewJobsQuery, @CurrentPrincipal() principal: Principal) {
    return this.crew.range(query, principal);
  }

  @Get(":id")
  @ApiOkResponse({ description: "One own job with checklist, photos (metadata) and status history.", schema: zodToOpenApi(CrewJobDetail) })
  @ApiResponse({ status: 404, ...problemResponse("Not one of your jobs.") })
  get(@Param("id", { schema: Uuid }) id: string, @CurrentPrincipal() principal: Principal) {
    return this.crew.get(id, principal);
  }

  @Audited({ entity: "job", action: "UPDATE" })
  @Post(":id/start")
  @HttpCode(200)
  @ApiOkResponse({ description: "The job, now IN_PROGRESS. `startedAt` is set by the database.", schema: zodToOpenApi(CrewJobDetail) })
  @ApiResponse({ status: 409, ...problemResponse("`job_invalid_transition` or `job_closed`.") })
  start(@Param("id", { schema: Uuid }) id: string, @CurrentPrincipal() principal: Principal) {
    return this.crew.start(id, principal);
  }

  @Audited({ entity: "job", action: "UPDATE" })
  @Post(":id/finish")
  @HttpCode(200)
  @ApiOkResponse({ description: "The job, now DONE. `completedAt` and `onSiteMinutes` are set by the database.", schema: zodToOpenApi(CrewJobDetail) })
  @ApiResponse({ status: 409, ...problemResponse("`job_checklist_incomplete` (required items open), `job_checklist_missing`, `job_invalid_transition` (not started) or `job_closed`.") })
  finish(@Param("id", { schema: Uuid }) id: string, @CurrentPrincipal() principal: Principal) {
    return this.crew.finish(id, principal);
  }

  @Audited({ entity: "checklist_item", action: "UPDATE" })
  @Patch(":id/checklist/:itemId")
  @ApiOkResponse({ description: "The job with the item ticked or cleared.", schema: zodToOpenApi(CrewJobDetail) })
  @ApiResponse({ status: 404, ...problemResponse("Not your job, or no such item.") })
  @ApiResponse({ status: 409, ...problemResponse("`job_closed`.") })
  tick(@Param("id", { schema: Uuid }) id: string, @Param("itemId", { schema: Uuid }) itemId: string, @Body({ schema: TickChecklistInput }) body: TickChecklistInput, @CurrentPrincipal() principal: Principal) {
    return this.crew.tick(id, itemId, body, principal);
  }

  @Audited({ entity: "job_notes", action: "UPDATE" })
  @Put(":id/notes")
  @ApiOkResponse({ description: "The job with its note replaced (empty text clears it).", schema: zodToOpenApi(CrewJobDetail) })
  @ApiResponse({ status: 409, ...problemResponse("`job_closed`.") })
  notes(@Param("id", { schema: Uuid }) id: string, @Body({ schema: JobNotesInput }) body: JobNotesInput, @CurrentPrincipal() principal: Principal) {
    return this.crew.setNotes(id, body, principal);
  }
}
