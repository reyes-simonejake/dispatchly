import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { mergeMap, type Observable } from "rxjs";
import type { AuthenticatedRequest } from "../auth/request.js";
import { AuditService } from "../db/audit.service.js";
import { AUDIT_EXEMPT, AUDITED, type AuditedOptions } from "./audited.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Pure: does this HTTP method change data? */
export function isMutation(method: string): boolean {
  return !SAFE_METHODS.has(method.toUpperCase());
}

/**
 * Global interceptor, registered AFTER TenantTransactionInterceptor so it runs inside the request transaction.
 * After a successful mutating handler it makes sure an audit row exists in that same transaction:
 *   - the service wrote one: nothing to do;
 *   - else the route has @Audited: write a minimal row (actor and company come from the DB context);
 *   - else (and not @AuditExempt): fail. The change rolls back with the request and the caller gets a 500, so an
 *     unaudited write can never be committed by forgetting a decorator.
 * Public routes have no transaction and are not touched here.
 */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly audit: AuditService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== "http") return next.handle();
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!req.principal || !isMutation(req.method)) return next.handle();
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(AUDIT_EXEMPT, targets)) return next.handle();
    const meta = this.reflector.getAllAndOverride<AuditedOptions | undefined>(AUDITED, targets);

    return next.handle().pipe(
      mergeMap(async (result) => {
        if (this.audit.countInCurrentTx() > 0) return result;
        if (!meta) throw new Error(`Mutation ${req.method} ${req.route?.path ?? "?"} wrote no audit row and has no @Audited metadata`);
        const params = req.params as Record<string, string | undefined>;
        const fromResult = (result as { id?: unknown } | null | undefined)?.id;
        const entityId = meta.entityId?.(result, params) ?? (typeof fromResult === "string" ? fromResult : params.id);
        if (!entityId) throw new Error(`Audited route ${req.method} ${req.route?.path ?? "?"} has no entity id`);
        await this.audit.record({ action: meta.action, entity: meta.entity, entityId });
        return result;
      }),
    );
  }
}
