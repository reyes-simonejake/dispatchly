import { Body, Controller, Headers, Param, Post, Req, Res } from "@nestjs/common";
import { ApiBearerAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiResponse, ApiTags } from "@nestjs/swagger";
import { CreatePaymentLinkInput, Payment, PaymentLink, RecordCashPaymentInput, Uuid } from "@dispatchly/shared";
import type { Response } from "express";
import { CurrentPrincipal, NoTenantTransaction, Roles } from "../auth/decorators.js";
import type { Principal } from "../auth/principal.js";
import type { AuthenticatedRequest } from "../auth/request.js";
import { Audited, AuditExempt } from "../common/audited.js";
import { problemResponse, zodToOpenApi } from "../common/openapi.js";
import { ManualPaymentsService } from "./manual-payments.service.js";
import { PayLinksService } from "./pay-links.service.js";
import { parseIdempotencyKey } from "./request-hash.js";

export const IDEMPOTENCY_HEADER = {
  name: "Idempotency-Key",
  required: true,
  description: "A new key (a UUID is ideal) per action, 8 to 255 letters, digits and - _ : . The same key with the same request returns the first answer again and moves no money twice; the same key with another request, invoice, payment or user is 422 `idempotency_key_reused`. Missing: 428 `idempotency_key_required`.",
};

/**
 * Money in on an invoice (docs/PAYMENTS.md §6, §7). Card pay links: ADMIN, and a CITY_MANAGER of the invoice's city (PAYMENT_LINK_ROLES).
 * Manual (cash, bank, other) payments: ADMIN only (MANUAL_PAYMENT_ROLES, D1). An invoice in another city or company is a 404.
 */
@ApiTags("payments")
@ApiBearerAuth()
@Controller("invoices")
export class InvoicePaymentsController {
  constructor(
    private readonly links: PayLinksService,
    private readonly manual: ManualPaymentsService,
  ) {}

  /**
   * A Stripe Checkout page (TEST MODE) for the invoice's whole amount due. The body is EMPTY: the amount is computed by the database from
   * the locked invoice. One open link per invoice: a second call hands out the open one (`reused: true`, 200). The customer pays on Stripe's
   * page; only the signed webhook credits the invoice (never the return page). Runs outside the request transaction so the Stripe call never
   * holds a database lock.
   */
  @Roles("ADMIN", "CITY_MANAGER")
  @NoTenantTransaction()
  @AuditExempt() // the service writes `payment_link.created` / `payment_link.reused` itself, in the same transaction as the change
  @Post(":id/payment-link")
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiCreatedResponse({ description: "A new pay link (or the replay of the request that made it).", schema: zodToOpenApi(PaymentLink) })
  @ApiOkResponse({ description: "The open link of this invoice, handed out again (`reused: true`).", schema: zodToOpenApi(PaymentLink) })
  @ApiResponse({ status: 400, ...problemResponse("`validation_failed`: any body field (e.g. `amountMinor`) or a badly shaped Idempotency-Key.") })
  @ApiResponse({ status: 403, ...problemResponse("`role_forbidden`: STAFF and SUBCONTRACTOR.") })
  @ApiResponse({ status: 404, ...problemResponse("No such invoice in your scope.") })
  @ApiResponse({ status: 409, ...problemResponse("`invoice_not_payable` (draft, void, paid or nothing due) or `invoice_has_pending_payment` (a link is being made or is about to expire: try again in a few minutes).") })
  @ApiResponse({ status: 422, ...problemResponse("`idempotency_key_reused`.") })
  @ApiResponse({ status: 428, ...problemResponse("`idempotency_key_required`.") })
  @ApiResponse({ status: 503, ...problemResponse("`payments_unavailable`: Stripe is not configured, refused, or could not be reached (retry with the same key).") })
  async paymentLink(
    @Param("id", { schema: Uuid }) id: string,
    @Body({ schema: CreatePaymentLinkInput }) _body: CreatePaymentLinkInput,
    @Headers("idempotency-key") key: string | undefined,
    @CurrentPrincipal() principal: Principal,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PaymentLink> {
    const idempotencyKey = parseIdempotencyKey(key);
    const { status, link } = await this.links.create(id, idempotencyKey, { principal, issuedAt: req.tokenIssuedAt ?? new Date(0) });
    res.status(status);
    return link;
  }

  /**
   * Money received outside Stripe (cash, bank transfer, other), ADMIN only. Not above the amount due, not dated in the future, and refused
   * while a card link is open. The invoice moves to PART_PAID or PAID; a DONE job moves to PAID when the invoice is paid in full.
   */
  @Roles("ADMIN")
  @Audited({ entity: "payment", action: "CREATE" })
  @Post(":id/payments")
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiCreatedResponse({ description: "The recorded payment (SUCCEEDED).", schema: zodToOpenApi(Payment) })
  @ApiResponse({ status: 400, ...problemResponse("`validation_failed`: e.g. method CARD (cards go through Stripe only), or a badly shaped Idempotency-Key.") })
  @ApiResponse({ status: 403, ...problemResponse("`role_forbidden`: only an ADMIN records cash or bank payments.") })
  @ApiResponse({ status: 404, ...problemResponse("No such invoice.") })
  @ApiResponse({ status: 409, ...problemResponse("`invoice_not_payable` or `invoice_has_pending_payment` (a card link is open).") })
  @ApiResponse({ status: 422, ...problemResponse("`payment_exceeds_balance`, `received_at_in_future`, `received_at_too_old` or `idempotency_key_reused`.") })
  @ApiResponse({ status: 428, ...problemResponse("`idempotency_key_required`.") })
  async recordPayment(
    @Param("id", { schema: Uuid }) id: string,
    @Body({ schema: RecordCashPaymentInput }) body: RecordCashPaymentInput,
    @Headers("idempotency-key") key: string | undefined,
    @CurrentPrincipal() principal: Principal,
  ): Promise<Payment> {
    const idempotencyKey = parseIdempotencyKey(key);
    return (await this.manual.record(id, body, idempotencyKey, principal)).payment;
  }
}
