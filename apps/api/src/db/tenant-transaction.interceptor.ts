import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor } from "@nestjs/common";
import { from, lastValueFrom, type Observable } from "rxjs";
import type { AuthenticatedRequest } from "../auth/request.js";
import { DbContextService } from "./db-context.service.js";
import { contextFromPrincipal } from "./session-context.js";

/**
 * Wraps every AUTHENTICATED request in one transaction whose RLS session comes from the verified principal.
 * Public routes run without a transaction; if they need the database they must call runAsSystem() explicitly.
 * A thrown error rolls the whole request back (including audit rows written in it).
 */
@Injectable()
export class TenantTransactionInterceptor implements NestInterceptor {
  constructor(private readonly db: DbContextService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== "http") return next.handle();
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!req.principal) return next.handle();
    const principal = req.principal;
    return from(this.db.run(contextFromPrincipal(principal), () => lastValueFrom(next.handle(), { defaultValue: undefined })));
  }
}
