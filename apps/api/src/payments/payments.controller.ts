import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Req, Res } from "@nestjs/common";
import { ApiAcceptedResponse, ApiBearerAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiResponse, ApiTags } from "@nestjs/swagger";
import { CancelPaymentLinkInput, paged, Payment, PaymentListItem, PaymentListQuery, Refund, RefundInput, Uuid } from "@dispatchly/shared";
import type { Response } from "express";
import { CurrentPrincipal, NoTenantTransaction, Roles } from "../auth/decorators.js";
import type { Principal } from "../auth/principal.js";
import type { AuthenticatedRequest } from "../auth/request.js";
import { AuditExempt } from "../common/audited.js";
import { problemResponse, zodToOpenApi } from "../common/openapi.js";
import { IDEMPOTENCY_HEADER } from "./invoice-payments.controller.js";
import { PayLinksService } from "./pay-links.service.js";
import { ReconciliationService } from "./reconciliation.service.js";
import { RefundsService } from "./refunds.service.js";
import { parseIdempotencyKey } from "./request-hash.js";

/** Payments (docs/PAYMENTS.md §6 to §8). Lists: ADMIN all cities, CITY_MANAGER own cities. Refunds: ADMIN only. */
@ApiTags("payments")
@ApiBearerAuth()
@Controller("payments")
export class PaymentsController {
  constructor(
    private readonly reconciliation: ReconciliationService,
    private readonly links: PayLinksService,
    private readonly refunds: RefundsService,
  ) {}

  /** Newest first, inside your cities (a `cityId` outside them returns an empty page). No card data and no provider ids. */
  @Roles("ADMIN", "CITY_MANAGER")
  @Get()
  @ApiOkResponse({ description: "A page of payments.", schema: zodToOpenApi(paged(PaymentListItem)) })
  @ApiResponse({ status: 400, ...problemResponse("`validation_failed`.") })
  @ApiResponse({ status: 403, ...problemResponse("`role_forbidden`.") })
  list(@Query({ schema: PaymentListQuery }) query: PaymentListQuery, @CurrentPrincipal() principal: Principal) {
    return this.reconciliation.listPayments(query, principal);
  }

  /**
   * Cancel an open card pay link: the Stripe page is expired first, then the payment closes as FAILED `cancelled`. If the customer already
   * paid, 409 (the payment shows as received shortly). Cancelling a cancelled link answers it again.
   */
  @Roles("ADMIN", "CITY_MANAGER")
  @NoTenantTransaction()
  @AuditExempt() // the service writes `payment_link.cancelled` itself, in the same transaction as the change
  @Post(":id/cancel-link")
  @HttpCode(200)
  @ApiOkResponse({ description: "The closed payment.", schema: zodToOpenApi(Payment) })
  @ApiResponse({ status: 404, ...problemResponse("No such payment in your scope.") })
  @ApiResponse({ status: 409, ...problemResponse("`payment_state_conflict`: not an open card link, or the customer already paid it.") })
  @ApiResponse({ status: 503, ...problemResponse("`payments_unavailable`: Stripe could not be reached; try again.") })
  cancelLink(
    @Param("id", { schema: Uuid }) id: string,
    @Body({ schema: CancelPaymentLinkInput }) _body: CancelPaymentLinkInput,
    @CurrentPrincipal() principal: Principal,
    @Req() req: AuthenticatedRequest,
  ): Promise<Payment> {
    return this.links.cancel(id, { principal, issuedAt: req.tokenIssuedAt ?? new Date(0) });
  }

  /**
   * Refund part or all of a received payment (ADMIN only, a reason is required). Cash and bank refunds settle at once (201, SUCCEEDED).
   * A card refund goes to Stripe: 201 PENDING when Stripe accepted it (the webhook settles it), 202 PENDING when Stripe's answer is not known
   * yet (retry with the same key, or leave it: the sweeper finishes it), 503 when Stripe refused it (the refund is FAILED, nothing moved).
   */
  @Roles("ADMIN")
  @NoTenantTransaction()
  @AuditExempt() // the service writes `refund.requested` / `refund.refused` itself, in the same transaction as the change
  @Post(":id/refunds")
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiCreatedResponse({ description: "The refund: SUCCEEDED (cash, bank) or PENDING (card, accepted by Stripe).", schema: zodToOpenApi(Refund) })
  @ApiAcceptedResponse({ description: "The card refund is PENDING and Stripe's answer is not known yet.", schema: zodToOpenApi(Refund) })
  @ApiResponse({ status: 400, ...problemResponse("`validation_failed`.") })
  @ApiResponse({ status: 403, ...problemResponse("`role_forbidden`: only an ADMIN refunds.") })
  @ApiResponse({ status: 404, ...problemResponse("No such payment.") })
  @ApiResponse({ status: 409, ...problemResponse("`payment_not_refundable`: not received, or nothing left to refund.") })
  @ApiResponse({ status: 422, ...problemResponse("`refund_exceeds_payment` or `idempotency_key_reused`.") })
  @ApiResponse({ status: 428, ...problemResponse("`idempotency_key_required`.") })
  @ApiResponse({ status: 503, ...problemResponse("`payments_unavailable`: Stripe refused the refund (it is FAILED) or is not configured.") })
  async refund(
    @Param("id", { schema: Uuid }) id: string,
    @Body({ schema: RefundInput }) body: RefundInput,
    @Headers("idempotency-key") key: string | undefined,
    @CurrentPrincipal() principal: Principal,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Refund> {
    const idempotencyKey = parseIdempotencyKey(key);
    const outcome = await this.refunds.create(id, body, idempotencyKey, { principal, issuedAt: req.tokenIssuedAt ?? new Date(0) });
    res.status(outcome.status);
    return outcome.refund;
  }
}
