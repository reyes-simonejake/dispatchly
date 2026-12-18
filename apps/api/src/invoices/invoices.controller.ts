import { Body, Controller, Get, HttpCode, Param, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiCreatedResponse, ApiOkResponse, ApiResponse, ApiTags } from "@nestjs/swagger";
import { CreateInvoiceFromJobInput, Invoice, InvoiceDetail, InvoiceListQuery, paged, SendInvoiceInput, Uuid, VoidInvoiceInput } from "@dispatchly/shared";
import { CurrentPrincipal, Roles } from "../auth/decorators.js";
import type { Principal } from "../auth/principal.js";
import { Audited } from "../common/audited.js";
import { problemResponse, zodToOpenApi } from "../common/openapi.js";
import { InvoicesService } from "./invoices.service.js";

/**
 * Customer invoices (SPEC §4.7). ADMIN (every city) and CITY_MANAGER (own cities) only: STAFF and SUBCONTRACTOR get 403 here and see no
 * row in Postgres (RLS). An invoice or job in another city or company is a 404, never a 403 that would confirm it exists. There is no
 * edit and no delete: an invoice copied from a quote is never retyped, and a mistake is fixed by voiding it and generating a new one.
 * Payments, refunds and webhooks are Phase 4b.
 */
@ApiTags("invoices")
@ApiBearerAuth()
@Roles("ADMIN", "CITY_MANAGER")
@Controller("invoices")
export class InvoicesController {
  constructor(private readonly invoices: InvoicesService) {}

  /**
   * Newest first. `overdue=true`: sent or part paid and past the due date (never a stored status). Filters: status, customerId, jobId, cityId,
   * and `q` (invoice number, customer name or job reference; ignores case; every character literal; up to 100 characters). All filters
   * combine (AND) inside your cities, and `total` counts the filtered rows. Each item carries `amountDueMinor` (what is still owed).
   */
  @Get()
  @ApiOkResponse({ description: "A page of invoices in your cities, newest first.", schema: zodToOpenApi(paged(Invoice)) })
  @ApiResponse({ status: 400, ...problemResponse("`validation_failed`: e.g. `q` longer than 100 characters or holding a NUL character.") })
  @ApiResponse({ status: 403, ...problemResponse("`role_forbidden`: STAFF and SUBCONTRACTOR have no access to invoices.") })
  list(@Query({ schema: InvoiceListQuery }) query: InvoiceListQuery, @CurrentPrincipal() principal: Principal) {
    return this.invoices.list(query, principal);
  }

  @Get(":id")
  @ApiOkResponse({ description: "The invoice with its lines and payments; `amountDueMinor` and `creditMinor` come from the shared totals function; `companyName` is the issuer's display name for the printed copy.", schema: zodToOpenApi(InvoiceDetail) })
  @ApiResponse({ status: 404, ...problemResponse("No such invoice in your scope.") })
  get(@Param("id", { schema: Uuid }) id: string, @CurrentPrincipal() principal: Principal) {
    return this.invoices.get(id, principal);
  }

  /**
   * Generate a DRAFT invoice from a DONE (or PAID) job. When the job was booked from an accepted quote, the invoice COPIES the quote's lines,
   * discount, reason and VAT, and carries any deposit taken on it; send only `jobId`. A job without a quote needs `lines` (price-list items are
   * priced by the server; custom lines as typed) and optionally a discount with its reason. Totals are always computed by the server and the
   * number (INV-000123) is assigned by the database.
   */
  @Audited({ entity: "invoice", action: "CREATE" })
  @Post()
  @ApiCreatedResponse({ description: "The draft invoice.", schema: zodToOpenApi(InvoiceDetail) })
  @ApiResponse({ status: 404, ...problemResponse("`not_found`: no such job in your scope.") })
  @ApiResponse({ status: 409, ...problemResponse("`job_not_done`, `job_has_invoice` (carries `invoiceId` and `invoiceNumber` of the live invoice) or `quote_not_accepted`.") })
  @ApiResponse({
    status: 422,
    ...problemResponse("`invoice_lines_from_quote`, `job_has_no_quote`, `unknown_price_item`, `price_item_other_city`, `discount_reason_required`, `discount_reason_without_discount` or `amount_invalid`."),
  })
  create(@Body({ schema: CreateInvoiceFromJobInput }) body: CreateInvoiceFromJobInput, @CurrentPrincipal() principal: Principal) {
    return this.invoices.create(body, principal);
  }

  /**
   * DRAFT to SENT: the invoice freezes, `issuedAt` is stamped and `dueAt` = issuedAt + `dueInDays` (default 7, 0 = due on receipt). An invoice
   * whose carried deposit already covers part or all of it moves straight to PART_PAID or PAID. Nothing is delivered to the customer yet.
   * Sending again is 409 (no second send, no moved due date).
   */
  @Audited({ entity: "invoice", action: "UPDATE" })
  @Post(":id/send")
  @HttpCode(200)
  @ApiOkResponse({ description: "The sent invoice.", schema: zodToOpenApi(InvoiceDetail) })
  @ApiResponse({ status: 404, ...problemResponse("No such invoice in your scope.") })
  @ApiResponse({ status: 409, ...problemResponse("`invoice_invalid_transition`: only a draft can be sent (carries the current `invoiceStatus`).") })
  send(@Param("id", { schema: Uuid }) id: string, @Body({ schema: SendInvoiceInput }) body: SendInvoiceInput, @CurrentPrincipal() principal: Principal) {
    return this.invoices.send(id, body, principal);
  }

  /**
   * DRAFT or SENT with nothing paid to VOID, with a reason (3 to 500 characters, audited). Final. The job can then be invoiced again.
   * Refused while any payment on it is still PENDING (a card deposit still processing): a VOID invoice can never take that money later.
   */
  @Audited({ entity: "invoice", action: "UPDATE" })
  @Post(":id/void")
  @HttpCode(200)
  @ApiOkResponse({ description: "The void invoice.", schema: zodToOpenApi(InvoiceDetail) })
  @ApiResponse({ status: 404, ...problemResponse("No such invoice in your scope.") })
  @ApiResponse({ status: 409, ...problemResponse("`invoice_has_payments` (refund first), `invoice_has_pending_payment` (a payment is still processing: wait) or `invoice_invalid_transition` (already void); all carry the current `invoiceStatus`.") })
  void(@Param("id", { schema: Uuid }) id: string, @Body({ schema: VoidInvoiceInput }) body: VoidInvoiceInput, @CurrentPrincipal() principal: Principal) {
    return this.invoices.void(id, body, principal);
  }
}
