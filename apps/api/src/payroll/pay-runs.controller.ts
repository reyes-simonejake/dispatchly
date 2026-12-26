import { Body, Controller, Get, Param, Post, Query, Res } from "@nestjs/common";
import { ApiBearerAuth, ApiCreatedResponse, ApiOkResponse, ApiResponse, ApiTags } from "@nestjs/swagger";
import { BuildPayRunInput, paged, PayRunDetail, PayRunListQuery, PayRunSummary, Uuid } from "@dispatchly/shared";
import type { Response } from "express";
import { CityScoped, CurrentPrincipal, Roles } from "../auth/decorators.js";
import type { Principal } from "../auth/principal.js";
import { AuditExempt } from "../common/audited.js";
import { problemResponse, zodToOpenApi } from "../common/openapi.js";
import { PayRunsService } from "./pay-runs.service.js";

/** Pay runs, one per city and half month (docs/PAYROLL.md §5). ADMIN, and a CITY_MANAGER for their own cities; another city's run is a 404. */
@ApiTags("payroll")
@ApiBearerAuth()
@Roles("ADMIN", "CITY_MANAGER")
@Controller("pay-runs")
export class PayRunsController {
  constructor(private readonly pay: PayRunsService) {}

  @CityScoped({ from: "query", key: "cityId" })
  @Get()
  @ApiOkResponse({ description: "Newest period first.", schema: zodToOpenApi(paged(PayRunSummary)) })
  list(@Query({ schema: PayRunListQuery }) query: PayRunListQuery, @CurrentPrincipal() principal: Principal) {
    return this.pay.listRuns(query, principal);
  }

  @Get(":id")
  @ApiOkResponse({ description: "The run with its statements and what a manager should check.", schema: zodToOpenApi(PayRunDetail) })
  @ApiResponse({ status: 404, ...problemResponse("No such pay run in your scope.") })
  get(@Param("id", { schema: Uuid }) id: string, @CurrentPrincipal() principal: Principal): Promise<PayRunDetail> {
    return this.pay.getRun(id, principal);
  }

  /** Builds the draft, or recalculates it. Safe to repeat: nothing is ever counted twice. */
  @CityScoped({ from: "body", key: "cityId" })
  @AuditExempt() // app_pay_run_build writes the audit row
  @Post()
  @ApiCreatedResponse({ description: "A new draft.", schema: zodToOpenApi(PayRunDetail) })
  @ApiOkResponse({ description: "The existing draft, recalculated.", schema: zodToOpenApi(PayRunDetail) })
  @ApiResponse({ status: 409, ...problemResponse("`pay_run_draft_exists` (carries `payRunId`: approve that one first) or `pay_statement_invalid_transition` (this period is already approved).") })
  @ApiResponse({ status: 422, ...problemResponse("`pay_period_invalid`: the period has not started.") })
  async build(@Body({ schema: BuildPayRunInput }) body: BuildPayRunInput, @CurrentPrincipal() principal: Principal, @Res({ passthrough: true }) res: Response): Promise<PayRunDetail> {
    const { created, run } = await this.pay.build(body, principal);
    res.status(created ? 201 : 200);
    return run;
  }
}
