import { Body, Controller, Get, HttpCode, Param, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiCreatedResponse, ApiOkResponse, ApiResponse, ApiTags } from "@nestjs/swagger";
import { CreateQuoteInput, paged, Quote, QuoteListQuery, SendQuoteInput, Uuid } from "@dispatchly/shared";
import { CityScoped, CurrentPrincipal, Roles } from "../auth/decorators.js";
import type { Principal } from "../auth/principal.js";
import { Audited } from "../common/audited.js";
import { problemResponse, zodToOpenApi } from "../common/openapi.js";
import { QuotesService } from "./quotes.service.js";

/**
 * Quotes for staff. Subcontractors never reach these routes (role guard here, RLS in Postgres). STAFF see and write only quotes of their own
 * leads (RLS), from the price list and with no discount; managers may also price a custom line and give a discount.
 * An id from another city is a 404 (never a 403 that would confirm it exists).
 */
@ApiTags("quotes")
@ApiBearerAuth()
@Roles("ADMIN", "CITY_MANAGER", "STAFF")
@Controller("quotes")
export class QuotesController {
  constructor(private readonly quotes: QuotesService) {}

  @Get()
  @ApiOkResponse({ description: "A page of quotes, newest first.", schema: zodToOpenApi(paged(Quote)) })
  list(@Query({ schema: QuoteListQuery }) query: QuoteListQuery) {
    return this.quotes.list(query);
  }

  @Get(":id")
  @ApiOkResponse({ description: "The quote. `publicToken` is the secret of the customer link (null while a draft): never log it.", schema: zodToOpenApi(Quote) })
  @ApiResponse({ status: 404, ...problemResponse("No such quote in your scope.") })
  get(@Param("id", { schema: Uuid }) id: string) {
    return this.quotes.get(id);
  }

  /**
   * New DRAFT quote. Totals are computed by the server: lines + 12% VAT - discount (integer centavos). A price-list line takes its price from the
   * price list; any price the client sends for it is refused by the schema. A custom line (`description` + `unitPriceMinor`) and a discount are for managers only.
   */
  @CityScoped({ from: "body", key: "cityId" })
  @Audited({ entity: "quote", action: "CREATE" })
  @Post()
  @ApiCreatedResponse({ description: "The draft quote.", schema: zodToOpenApi(Quote) })
  @ApiResponse({ status: 403, ...problemResponse("`city_forbidden`, or `quote_needs_manager` (custom price or discount as STAFF).") })
  @ApiResponse({ status: 422, ...problemResponse("`unknown_price_item`, `price_item_other_city`, `customer_not_found`, `city_mismatch`, `lead_mismatch` or `amount_invalid`.") })
  create(@Body({ schema: CreateQuoteInput }) body: CreateQuoteInput, @CurrentPrincipal() principal: Principal) {
    return this.quotes.create(body, principal);
  }

  /**
   * DRAFT to SENT. The price freezes and `validUntil` is set. Returns the quote with `publicToken`: the customer link is `<web origin>/quote/<publicToken>`.
   * It does NOT deliver anything: it queues one entry in the messages log (kind QUOTE_SENT, provider demo-log; e-mail, else SMS, else skipped; masked recipient;
   * the link is NOT in the text) and moves an early-stage lead to Quoted. Staff must share the link themselves. Sending again is 409.
   */
  @Audited({ entity: "quote", action: "UPDATE" })
  @Post(":id/send")
  @HttpCode(200)
  @ApiOkResponse({ description: "The sent quote.", schema: zodToOpenApi(Quote) })
  @ApiResponse({ status: 404, ...problemResponse("No such quote in your scope.") })
  @ApiResponse({ status: 409, ...problemResponse("`quote_invalid_transition`: only a draft can be sent.") })
  send(@Param("id", { schema: Uuid }) id: string, @Body({ schema: SendQuoteInput }) body: SendQuoteInput, @CurrentPrincipal() principal: Principal) {
    return this.quotes.send(id, body, principal);
  }
}
