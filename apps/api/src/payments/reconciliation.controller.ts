import { Body, Controller, Get, HttpCode, Param, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOkResponse, ApiResponse, ApiTags } from "@nestjs/swagger";
import { paged, PaymentAnomaly, PaymentAnomalyListQuery, ReconciliationQuery, ReconciliationReport, ResolveAnomalyInput, Uuid } from "@dispatchly/shared";
import { CurrentPrincipal, Roles } from "../auth/decorators.js";
import type { Principal } from "../auth/principal.js";
import { Audited } from "../common/audited.js";
import { problemResponse, zodToOpenApi } from "../common/openapi.js";
import { ReconciliationService } from "./reconciliation.service.js";

/** Reconciliation (docs/PAYMENTS.md §8): ADMIN every city, CITY_MANAGER own cities. Resolving an anomaly: ADMIN only. */
@ApiTags("reconciliation")
@ApiBearerAuth()
@Controller("reconciliation")
export class ReconciliationController {
  constructor(private readonly reconciliation: ReconciliationService) {}

  /**
   * Every issued invoice in [from, to] (UTC days, at most 366) with what Stripe and the books say: MATCHED, OPEN (money still owed, nothing
   * wrong) or MISMATCH with its reasons. `summary` counts every filtered row, not just the page. A `cityId` outside your cities is empty.
   */
  @Roles("ADMIN", "CITY_MANAGER")
  @Get()
  @ApiOkResponse({ description: "The reconciliation page and its summary.", schema: zodToOpenApi(ReconciliationReport) })
  @ApiResponse({ status: 400, ...problemResponse("`validation_failed`: e.g. `from` after `to` or more than 366 days.") })
  @ApiResponse({ status: 403, ...problemResponse("`role_forbidden`.") })
  @ApiResponse({ status: 422, ...problemResponse("`reconciliation_too_large`: more than 5000 invoices; pick fewer days or one city.") })
  report(@Query({ schema: ReconciliationQuery }) query: ReconciliationQuery, @CurrentPrincipal() principal: Principal) {
    return this.reconciliation.report(query, principal);
  }

  /** Things the payment checks flagged (a wrong amount, an unknown session, a dispute...). Unresolved by default. */
  @Roles("ADMIN", "CITY_MANAGER")
  @Get("anomalies")
  @ApiOkResponse({ description: "A page of anomalies, newest first.", schema: zodToOpenApi(paged(PaymentAnomaly)) })
  @ApiResponse({ status: 403, ...problemResponse("`role_forbidden`.") })
  anomalies(@Query({ schema: PaymentAnomalyListQuery }) query: PaymentAnomalyListQuery, @CurrentPrincipal() principal: Principal) {
    return this.reconciliation.anomalies(query, principal);
  }

  /** Mark an anomaly handled, with a note of what was done (3 to 500 characters). Once only. */
  @Roles("ADMIN")
  @Audited({ entity: "payment_anomaly", action: "UPDATE" })
  @Post("anomalies/:id/resolve")
  @HttpCode(200)
  @ApiOkResponse({ description: "The resolved anomaly.", schema: zodToOpenApi(PaymentAnomaly) })
  @ApiResponse({ status: 403, ...problemResponse("`role_forbidden`: only an ADMIN resolves anomalies.") })
  @ApiResponse({ status: 404, ...problemResponse("No such anomaly.") })
  @ApiResponse({ status: 409, ...problemResponse("`anomaly_already_resolved`.") })
  @ApiResponse({ status: 422, ...problemResponse("`validation_failed`: the note.") })
  resolve(@Param("id", { schema: Uuid }) id: string, @Body({ schema: ResolveAnomalyInput }) body: ResolveAnomalyInput, @CurrentPrincipal() principal: Principal) {
    return this.reconciliation.resolve(id, body, principal);
  }
}
