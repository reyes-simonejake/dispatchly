import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Post, Req } from "@nestjs/common";
import { ApiBearerAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiResponse, ApiTags } from "@nestjs/swagger";
import { ApprovePayStatementInput, PayAdjustmentInput, PayStatementDetail, Uuid } from "@dispatchly/shared";
import { CurrentPrincipal, NoTenantTransaction, Roles } from "../auth/decorators.js";
import type { Principal } from "../auth/principal.js";
import type { AuthenticatedRequest } from "../auth/request.js";
import { AuditExempt } from "../common/audited.js";
import { problemResponse, zodToOpenApi } from "../common/openapi.js";
import { parseIdempotencyKey } from "../payments/request-hash.js";
import { PayRunsService } from "./pay-runs.service.js";

const FORBIDDEN = { status: 403, ...problemResponse("`pay_statement_own`: never your own pay. `forbidden`: a manager's pay is handled by an ADMIN. `role_forbidden`: STAFF and SUBCONTRACTOR.") };
const NOT_FOUND = { status: 404, ...problemResponse("No such statement in your scope, or a recalculation removed it.") };

/** One person's pay in a run: DRAFT, then APPROVED, then PAID (docs/PAYROLL.md §5). Every change answers with the whole updated statement. */
@ApiTags("payroll")
@ApiBearerAuth()
@Roles("ADMIN", "CITY_MANAGER")
@Controller("pay-statements")
export class PayStatementsController {
  constructor(private readonly pay: PayRunsService) {}

  @Get(":id")
  @ApiOkResponse({ description: "The statement with its lines.", schema: zodToOpenApi(PayStatementDetail) })
  @ApiResponse(NOT_FOUND)
  get(@Param("id", { schema: Uuid }) id: string, @CurrentPrincipal() principal: Principal): Promise<PayStatementDetail> {
    return this.pay.getStatement(id, principal);
  }

  /** The one amount a person types in. Draft only, with a reason. */
  @AuditExempt() // app_pay_adjustment_add writes the audit row
  @Post(":id/adjustments")
  @ApiHeader({ name: "Idempotency-Key", required: true, description: "A new key (a UUID is ideal) per adjustment. The same key with the same request adds nothing twice; with another request it is 422 `idempotency_key_reused`. Missing: 428." })
  @ApiCreatedResponse({ description: "The statement with the adjustment on it.", schema: zodToOpenApi(PayStatementDetail) })
  @ApiResponse(FORBIDDEN)
  @ApiResponse(NOT_FOUND)
  @ApiResponse({ status: 409, ...problemResponse("`pay_statement_invalid_transition`: it is no longer a draft.") })
  @ApiResponse({ status: 422, ...problemResponse("`idempotency_key_reused`, or an amount that cannot be used.") })
  @ApiResponse({ status: 428, ...problemResponse("`idempotency_key_required`.") })
  addAdjustment(
    @Param("id", { schema: Uuid }) id: string,
    @Body({ schema: PayAdjustmentInput }) body: PayAdjustmentInput,
    @Headers("idempotency-key") key: string | undefined,
    @CurrentPrincipal() principal: Principal,
  ): Promise<PayStatementDetail> {
    return this.pay.addAdjustment(id, body, parseIdempotencyKey(key), principal);
  }

  @AuditExempt() // app_pay_adjustment_remove writes the audit row
  @Delete(":id/adjustments/:lineId")
  @ApiOkResponse({ description: "The statement without it.", schema: zodToOpenApi(PayStatementDetail) })
  @ApiResponse(FORBIDDEN)
  @ApiResponse(NOT_FOUND)
  @ApiResponse({ status: 409, ...problemResponse("`pay_statement_invalid_transition`: not a draft, or the line was worked out by the system.") })
  removeAdjustment(@Param("id", { schema: Uuid }) id: string, @Param("lineId", { schema: Uuid }) lineId: string, @CurrentPrincipal() principal: Principal): Promise<PayStatementDetail> {
    return this.pay.removeAdjustment(id, lineId, principal);
  }

  /** Send the total on the screen. If it is different now, the draft is recalculated and the answer is 409, so nobody approves a sum they did not see. */
  @NoTenantTransaction() // a refusal must still leave a recalculated draft behind: see PayRunsService.approve
  @AuditExempt() // app_pay_statement_approve writes the audit row
  @Post(":id/approve")
  @HttpCode(200)
  @ApiOkResponse({ description: "The approved, numbered and frozen statement.", schema: zodToOpenApi(PayStatementDetail) })
  @ApiResponse(FORBIDDEN)
  @ApiResponse(NOT_FOUND)
  @ApiResponse({ status: 409, ...problemResponse("`pay_run_changed` (reload and check again), `payout_amount_missing`, or `pay_statement_invalid_transition` (already approved).") })
  @ApiResponse({ status: 422, ...problemResponse("`pay_period_invalid`: the period has not ended yet.") })
  approve(@Param("id", { schema: Uuid }) id: string, @Body({ schema: ApprovePayStatementInput }) body: ApprovePayStatementInput, @CurrentPrincipal() principal: Principal, @Req() req: AuthenticatedRequest): Promise<PayStatementDetail> {
    return this.pay.approve(id, body, { principal, issuedAt: req.tokenIssuedAt ?? new Date(0) });
  }

  /** Records that the person was paid. No money moves. */
  @AuditExempt() // app_pay_statement_mark_paid writes the audit row
  @Post(":id/mark-paid")
  @HttpCode(200)
  @ApiOkResponse({ description: "The paid statement.", schema: zodToOpenApi(PayStatementDetail) })
  @ApiResponse(FORBIDDEN)
  @ApiResponse(NOT_FOUND)
  @ApiResponse({ status: 409, ...problemResponse("`pay_statement_invalid_transition`: only an approved statement is marked paid.") })
  markPaid(@Param("id", { schema: Uuid }) id: string, @CurrentPrincipal() principal: Principal): Promise<PayStatementDetail> {
    return this.pay.markPaid(id, principal);
  }
}
