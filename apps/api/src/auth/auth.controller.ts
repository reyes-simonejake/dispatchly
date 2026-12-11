import { Body, Controller, HttpCode, Post, Req } from "@nestjs/common";
import { ApiBearerAuth, ApiBody, ApiOkResponse, ApiResponse, ApiTags } from "@nestjs/swagger";
import { LoginInput, LoginResponse, RefreshInput } from "@dispatchly/shared";
import { AuditExempt } from "../common/audited.js";
import { problemResponse, zodToOpenApi } from "../common/openapi.js";
import { RateLimit } from "../common/rate-limit.guard.js";
import { AuthService } from "./auth.service.js";
import { NoTenantTransaction, Public } from "./decorators.js";
import type { AuthenticatedRequest } from "./request.js";

@ApiTags("auth")
@Controller("auth")
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  /** Email and password (plus `totp` for accounts with 2FA) for one company. A bad email or password is always the same 401. */
  @Public()
  @RateLimit({ limit: 20, windowSec: 60 })
  @Post("login")
  @HttpCode(200)
  @ApiBody({ schema: zodToOpenApi(LoginInput, "input") })
  @ApiOkResponse({ description: "Signed in. The refresh token is single-use: store the new one every time.", schema: zodToOpenApi(LoginResponse) })
  @ApiResponse({ status: 400, ...problemResponse("The body is not valid.") })
  @ApiResponse({ status: 401, ...problemResponse("`invalid_credentials` (bad email or password, any reason). After a correct password on a 2FA account: `totp_required` (send `totp`), `totp_invalid` (wrong or already used code) or `totp_not_supported` (the server cannot verify codes).") })
  @ApiResponse({ status: 429, ...problemResponse("Too many attempts for this account from your address (or, rarely, from everywhere). See the Retry-After header.") })
  login(@Body({ schema: LoginInput }) body: LoginInput, @Req() req: AuthenticatedRequest): Promise<LoginResponse> {
    return this.auth.login(body, { userAgent: req.headers["user-agent"], ip: req.ip });
  }

  /** Trades a refresh token for a new access token AND a new refresh token. The old refresh token stops working. */
  @Public()
  @RateLimit({ limit: 60, windowSec: 60 })
  @Post("refresh")
  @HttpCode(200)
  @ApiBody({ schema: zodToOpenApi(RefreshInput, "input") })
  @ApiOkResponse({ description: "New token pair and the current session.", schema: zodToOpenApi(LoginResponse) })
  @ApiResponse({ status: 401, ...problemResponse("`refresh_invalid` (unknown, expired, or the login is older than 30 days) or `refresh_reused` (an old token came back: the whole login was closed).") })
  @ApiResponse({ status: 429, ...problemResponse("Too many requests.") })
  refresh(@Body({ schema: RefreshInput }) body: RefreshInput, @Req() req: AuthenticatedRequest): Promise<LoginResponse> {
    return this.auth.refresh(body.refreshToken, { userAgent: req.headers["user-agent"] });
  }

  /** Ends this login and every access token of the user issued so far (other devices just refresh). The refresh token is the proof. Always 204. */
  @Public()
  @RateLimit({ limit: 60, windowSec: 60 })
  @Post("logout")
  @HttpCode(204)
  @ApiBody({ schema: zodToOpenApi(RefreshInput, "input") })
  @ApiResponse({ status: 204, description: "Done (also when the token was unknown)." })
  async logout(@Body({ schema: RefreshInput }) body: RefreshInput): Promise<void> {
    await this.auth.logout(body.refreshToken);
  }

  /** Ends every login of the signed-in user and invalidates their access tokens issued before now. */
  @ApiBearerAuth()
  @NoTenantTransaction()
  @AuditExempt()
  @RateLimit({ limit: 10, windowSec: 60 })
  @Post("logout-all")
  @HttpCode(204)
  @ApiResponse({ status: 204, description: "All sessions closed. Sign in again." })
  @ApiResponse({ status: 401, ...problemResponse("Missing, invalid or stale token.") })
  async logoutAll(@Req() req: AuthenticatedRequest): Promise<void> {
    await this.auth.logoutEverywhere(req.principal!, req.tokenIssuedAt ?? new Date(0));
  }
}
