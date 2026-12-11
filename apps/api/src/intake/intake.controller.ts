import { Body, Controller, HttpCode, Post, Req } from "@nestjs/common";
import { ApiBody, ApiCreatedResponse, ApiResponse, ApiTags } from "@nestjs/swagger";
import { PublicLeadInput, PublicLeadReceipt } from "@dispatchly/shared";
import type { Request } from "express";
import { Public } from "../auth/decorators.js";
import { problemResponse, zodToOpenApi } from "../common/openapi.js";
import { RateLimit } from "../common/rate-limit.guard.js";
import { IntakeService } from "./intake.service.js";

@ApiTags("leads")
@Controller("leads")
export class IntakeController {
  constructor(private readonly intake: IntakeService) {}

  /**
   * Public booking and quote form (no login). Captures utm_*, gclid, fbclid, landing page and referrer as the
   * lead's first-touch source. The channel is derived by the server. Always answers `{ status: "received" }`.
   */
  @Public()
  @RateLimit({ limit: 10, windowSec: 60, onDown: "closed" })
  @Post()
  @HttpCode(201)
  @ApiBody({ schema: zodToOpenApi(PublicLeadInput, "input") })
  @ApiCreatedResponse({ description: "Received. Says nothing else, on purpose.", schema: zodToOpenApi(PublicLeadReceipt) })
  @ApiResponse({ status: 400, ...problemResponse("The body is not valid (`validation_failed` with field paths).") })
  @ApiResponse({ status: 404, ...problemResponse("Unknown or disabled widget key (`not_found`).") })
  @ApiResponse({ status: 413, ...problemResponse("The body is larger than 32 KB.") })
  @ApiResponse({ status: 415, ...problemResponse("The body is not application/json (`unsupported_media_type`). Form posts are refused.") })
  @ApiResponse({ status: 422, ...problemResponse("City or service not available (`unknown_city_or_service`) or a value the database refused.") })
  @ApiResponse({ status: 429, ...problemResponse("Too many submissions from this network address, or for this company this hour. See Retry-After (the seconds left in the wait).") })
  @ApiResponse({ status: 503, ...problemResponse("The shared rate limiter is unreachable, so this public form is closed rather than unlimited (`rate_limit_unavailable`). See Retry-After.") })
  submit(@Body({ schema: PublicLeadInput }) body: PublicLeadInput, @Req() req: Request): Promise<PublicLeadReceipt> {
    return this.intake.submit(body, { ip: req.ip });
  }
}
