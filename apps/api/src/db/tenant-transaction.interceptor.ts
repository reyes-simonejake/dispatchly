import { type CallHandler, type ExecutionContext, Inject, Injectable, type NestInterceptor } from "@nestjs/common";
import { from, lastValueFrom, type Observable } from "rxjs";
import { Reflector } from "@nestjs/core";
import { NO_TENANT_TX } from "../auth/decorators.js";
import { PRINCIPAL_VALIDATOR, type PrincipalValidator } from "../auth/principal-validator.js";
import type { AuthenticatedRequest } from "../auth/request.js";
import { ProblemException } from "../common/problem-details.js";
import { DbContextService } from "./db-context.service.js";
import { contextFromPrincipal } from "./session-context.js";

/**
 * Wraps every AUTHENTICATED request in one transaction whose RLS session comes from the verified principal.
 * Before the handler runs, the token's role, cities and active state are re-checked against the database inside
 * that same transaction (SEC-10); a stale token gets 401 `session_stale` and the client must sign in or refresh.
 * Public routes run without a transaction; if they need the database they must call runAsSystem() explicitly.
 * A thrown error rolls the whole request back (including audit rows written in it).
 */
@Injectable()
export class TenantTransactionInterceptor implements NestInterceptor {
  constructor(
    private readonly db: DbContextService,
    @Inject(PRINCIPAL_VALIDATOR) private readonly validator: PrincipalValidator,
    private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== "http") return next.handle();
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!req.principal) return next.handle();
    if (this.reflector.getAllAndOverride<boolean>(NO_TENANT_TX, [context.getHandler(), context.getClass()])) return next.handle();
    const principal = req.principal;
    // Missing iat cannot happen (JwtAuthGuard requires it); epoch 0 fails closed against sessionsValidAfter.
    const issuedAt = req.tokenIssuedAt ?? new Date(0);
    return from(
      this.db.run(contextFromPrincipal(principal), async () => {
        if (await this.validator.staleReason(principal, issuedAt)) {
          throw new ProblemException({ type: "about:blank", title: "Unauthorized", status: 401, detail: "Sign in to continue.", code: "session_stale" });
        }
        return lastValueFrom(next.handle(), { defaultValue: undefined });
      }),
    );
  }
}
