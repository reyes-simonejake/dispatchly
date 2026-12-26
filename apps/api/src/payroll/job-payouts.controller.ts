import { Body, Controller, Get, Param, Put } from "@nestjs/common";
import { ApiBearerAuth, ApiOkResponse, ApiResponse, ApiTags } from "@nestjs/swagger";
import { JobPayout, SetPayoutInput, Uuid } from "@dispatchly/shared";
import { z } from "zod";
import { CurrentPrincipal, Roles } from "../auth/decorators.js";
import type { Principal } from "../auth/principal.js";
import { AuditExempt } from "../common/audited.js";
import { problemResponse, zodToOpenApi } from "../common/openapi.js";
import { PayRunsService } from "./pay-runs.service.js";

/** What each subcontractor on a job was promised (docs/PAYROLL.md §2). Managers only: crew never see each other's amounts. */
@ApiTags("payroll")
@ApiBearerAuth()
@Roles("ADMIN", "CITY_MANAGER")
@Controller("jobs")
export class JobPayoutsController {
  constructor(private readonly pay: PayRunsService) {}

  @Get(":id/payouts")
  @ApiOkResponse({ description: "The subcontractors on the job. `payoutMinor` null = their standard rate per job.", schema: zodToOpenApi(z.array(JobPayout)) })
  @ApiResponse({ status: 404, ...problemResponse("No such job in your scope.") })
  list(@Param("id", { schema: Uuid }) id: string, @CurrentPrincipal() principal: Principal): Promise<JobPayout[]> {
    return this.pay.listPayouts(id, principal);
  }

  /** Sets or clears (null) the agreed amount, and recalculates the city's draft pay run. */
  @AuditExempt() // app_job_payout_set writes the audit row
  @Put(":id/assignments/:userId/payout")
  @ApiOkResponse({ description: "The new amount.", schema: zodToOpenApi(JobPayout) })
  @ApiResponse({ status: 403, ...problemResponse("`pay_statement_own`: nobody sets their own amount.") })
  @ApiResponse({ status: 404, ...problemResponse("No such job in your scope, or that person is not a subcontractor on it.") })
  @ApiResponse({ status: 409, ...problemResponse("`payout_locked`: it is on an approved statement. Add an adjustment instead.") })
  set(@Param("id", { schema: Uuid }) id: string, @Param("userId", { schema: Uuid }) userId: string, @Body({ schema: SetPayoutInput }) body: SetPayoutInput): Promise<JobPayout> {
    return this.pay.setPayout(id, userId, body);
  }
}
