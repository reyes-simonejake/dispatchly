import { Body, Controller, Get, HttpCode, Param, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOkResponse, ApiResponse, ApiTags } from "@nestjs/swagger";
import { InboxLead, LeadDetail, LeadListQuery, paged, ReassignLeadInput, RecordContactInput, Uuid } from "@dispatchly/shared";
import { CurrentPrincipal, Roles } from "../auth/decorators.js";
import type { Principal } from "../auth/principal.js";
import { Audited } from "../common/audited.js";
import { problemResponse, zodToOpenApi } from "../common/openapi.js";
import { LeadsService } from "./leads.service.js";

const PagedInboxLead = paged(InboxLead);

/**
 * Lead inbox. City scoping is enforced twice: Postgres RLS hides other cities' rows (so an id from another city
 * is a 404, never a 403 that would confirm it exists) and staff are narrowed to their own leads in the query.
 * STAFF never receive a manager's reassignment reason (SEC-17): `routingExplanation` says "Assigned to you by a
 * manager", and `routing` and `events` leave the manager's entries out.
 * SUBCONTRACTOR never reaches these routes (role guard) and has no table access (RLS).
 */
@ApiTags("leads")
@ApiBearerAuth()
@Roles("ADMIN", "CITY_MANAGER", "STAFF")
@Controller("leads")
export class LeadsController {
  constructor(private readonly leads: LeadsService) {}

  @Get()
  @ApiOkResponse({ description: "A page of leads, newest first (or soonest deadline first with sort=sla).", schema: zodToOpenApi(PagedInboxLead) })
  @ApiResponse({ status: 400, ...problemResponse("A query parameter is invalid.") })
  @ApiResponse({ status: 403, ...problemResponse("Role not allowed (subcontractors).") })
  list(@Query({ schema: LeadListQuery }) query: LeadListQuery, @CurrentPrincipal() principal: Principal) {
    return this.leads.list(query, principal);
  }

  @Get(":id")
  @ApiOkResponse({ description: "The lead with its timeline, routing log and SLA clock.", schema: zodToOpenApi(LeadDetail) })
  @ApiResponse({ status: 404, ...problemResponse("No such lead in your scope (also when it belongs to another city).") })
  get(@Param("id", { schema: Uuid }) id: string, @CurrentPrincipal() principal: Principal) {
    return this.leads.get(id, principal);
  }

  /** Manager override. The reason is required and recorded in the routing log, the timeline and the audit log. */
  @Roles("ADMIN", "CITY_MANAGER")
  @Audited({ entity: "lead", action: "OVERRIDE" })
  @Post(":id/reassign")
  @HttpCode(200)
  @ApiOkResponse({ description: "The updated lead.", schema: zodToOpenApi(LeadDetail) })
  @ApiResponse({ status: 404, ...problemResponse("No such lead in your scope.") })
  @ApiResponse({ status: 409, ...problemResponse("`lead_closed`: the lead is BOOKED or LOST.") })
  @ApiResponse({ status: 422, ...problemResponse("`assignee_not_eligible` (not active, wrong city or service, or not staff) or `same_assignee`.") })
  reassign(@Param("id", { schema: Uuid }) id: string, @Body({ schema: ReassignLeadInput }) body: ReassignLeadInput, @CurrentPrincipal() principal: Principal) {
    return this.leads.reassign(id, body, principal);
  }

  /** Clears `matchUnverified`: a manager confirmed who the person is. Calling it again changes nothing. */
  @Roles("ADMIN", "CITY_MANAGER")
  @Audited({ entity: "lead", action: "UPDATE" })
  @Post(":id/verify-match")
  @HttpCode(200)
  @ApiOkResponse({ description: "The updated lead (`matchUnverified: false`).", schema: zodToOpenApi(LeadDetail) })
  @ApiResponse({ status: 403, ...problemResponse("Managers and admins only.") })
  @ApiResponse({ status: 404, ...problemResponse("No such lead in your scope.") })
  verifyMatch(@Param("id", { schema: Uuid }) id: string, @CurrentPrincipal() principal: Principal) {
    return this.leads.verifyMatch(id, principal);
  }

  /** First contact made. Stops the SLA clock. Calling it again changes nothing. */
  @Audited({ entity: "lead", action: "UPDATE" })
  @Post(":id/contact")
  @HttpCode(200)
  @ApiOkResponse({ description: "The updated lead.", schema: zodToOpenApi(LeadDetail) })
  @ApiResponse({ status: 404, ...problemResponse("No such lead in your scope (staff: not assigned to you).") })
  @ApiResponse({ status: 409, ...problemResponse("`lead_unassigned` or `lead_closed`.") })
  contact(@Param("id", { schema: Uuid }) id: string, @Body({ schema: RecordContactInput }) body: RecordContactInput, @CurrentPrincipal() principal: Principal) {
    return this.leads.recordContact(id, body, principal);
  }
}
