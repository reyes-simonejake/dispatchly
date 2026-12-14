import { Body, Controller, Get, HttpCode, Param, Post } from "@nestjs/common";
import { ApiOkResponse, ApiResponse, ApiTags } from "@nestjs/swagger";
import { AcceptQuoteInput, DeclineQuoteInput, PublicQuote } from "@dispatchly/shared";
import { z } from "zod";
import { Public } from "../auth/decorators.js";
import { problemResponse, zodToOpenApi } from "../common/openapi.js";
import { RateLimit } from "../common/rate-limit.guard.js";
import { QuotesService } from "./quotes.service.js";

/** Lenient on purpose: a malformed token (empty, too long, NUL, odd characters) must look exactly like an unknown one (404), never a 400 or
 * a 500. The service checks its shape (PUBLIC_TOKEN_SHAPE) before it asks the database (SEC-30). */
const Token = z.string();

/**
 * The customer's quote page. No login: the unguessable token in the link IS the credential (a random UUID, 122 bits, unique, never listed).
 * Every response is only what the customer needs: first name, company name, lines, totals, dates. Unknown, draft and mistyped tokens are all
 * the same 404. Limits (shared Redis counters, closed when Redis is down): per network address on every route, and per token on answers.
 */
@ApiTags("public quotes")
@Public()
@Controller("public/quotes")
export class PublicQuotesController {
  constructor(private readonly quotes: QuotesService) {}

  @RateLimit({ limit: 30, windowSec: 60, onDown: "closed" })
  @Get(":token")
  @ApiOkResponse({ description: "The quote as the customer sees it.", schema: zodToOpenApi(PublicQuote) })
  @ApiResponse({ status: 404, ...problemResponse("The link is not valid.") })
  @ApiResponse({ status: 429, ...problemResponse("Too many requests from this address. See Retry-After.") })
  get(@Param("token", { schema: Token }) token: string) {
    return this.quotes.getPublic(token);
  }

  /** Accept with a typed name. Repeating it changes nothing. Needs a quote that is SENT and not past its date. */
  @RateLimit({ limit: 10, windowSec: 60, onDown: "closed" })
  @Post(":token/accept")
  @HttpCode(200)
  @ApiOkResponse({ description: "The quote, now ACCEPTED.", schema: zodToOpenApi(PublicQuote) })
  @ApiResponse({ status: 404, ...problemResponse("The link is not valid.") })
  @ApiResponse({ status: 409, ...problemResponse("`quote_expired` or `quote_already_answered` (declined).") })
  @ApiResponse({ status: 429, ...problemResponse("Too many requests. See Retry-After.") })
  accept(@Param("token", { schema: Token }) token: string, @Body({ schema: AcceptQuoteInput }) body: AcceptQuoteInput) {
    return this.quotes.accept(token, body);
  }

  @RateLimit({ limit: 10, windowSec: 60, onDown: "closed" })
  @Post(":token/decline")
  @HttpCode(200)
  @ApiOkResponse({ description: "The quote, now DECLINED.", schema: zodToOpenApi(PublicQuote) })
  @ApiResponse({ status: 404, ...problemResponse("The link is not valid.") })
  @ApiResponse({ status: 409, ...problemResponse("`quote_expired` or `quote_already_answered` (accepted).") })
  @ApiResponse({ status: 429, ...problemResponse("Too many requests. See Retry-After.") })
  decline(@Param("token", { schema: Token }) token: string, @Body({ schema: DeclineQuoteInput }) body: DeclineQuoteInput) {
    return this.quotes.decline(token, body);
  }
}
