import { type CanActivate, type ExecutionContext, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { ProblemException } from "../common/problem-details.js";
import { AccessTokenService, InvalidTokenError } from "./access-token.service.js";
import { IS_PUBLIC } from "./decorators.js";
import type { AuthenticatedRequest } from "./request.js";

const BEARER = /^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;

/** Global guard: every route needs a valid access token unless it is marked @Public(). Deny by default. */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: AccessTokenService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== "http") return false;
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [context.getHandler(), context.getClass()]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const match = BEARER.exec(req.headers.authorization ?? "");
    if (!match?.[1]) throw unauthorized("missing_token", "Sign in to continue.");
    try {
      const { principal, issuedAt, expiresAt } = await this.tokens.verify(match[1]);
      req.principal = principal;
      req.tokenIssuedAt = issuedAt;
      req.tokenExpiresAt = expiresAt;
      return true;
    } catch (err) {
      if (err instanceof InvalidTokenError && err.reason === "expired") throw unauthorized("token_expired", "Your session expired. Sign in again.");
      throw unauthorized("invalid_token", "Sign in to continue.");
    }
  }
}

function unauthorized(code: string, detail: string): ProblemException {
  return new ProblemException({ type: "about:blank", title: "Unauthorized", status: 401, detail, code });
}
