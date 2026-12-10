import { SetMetadata } from "@nestjs/common";
import type { AuditAction } from "@dispatchly/shared";

export const AUDITED = "dispatchly:audited";

export interface AuditedOptions {
  /** Entity name in audit_logs, e.g. "lead". */
  entity: string;
  action: AuditAction;
  /** Where the entity id is found when the service did not write its own audit row. Default: `result.id`, then `params.id`. */
  entityId?: (result: unknown, params: Record<string, string | undefined>) => string | undefined;
}

/**
 * Declares that a mutating route is audited (SPEC 4.13: audit log on every write). Services should write a richer
 * row themselves with AuditService.record (before/after, reason). This metadata is the safety net: if the handler
 * wrote none, the AuditInterceptor writes a minimal row. A mutation with neither is refused (and rolled back), and
 * a unit test walks every route to prove none is missing.
 */
export const Audited = (options: AuditedOptions) => SetMetadata(AUDITED, options);

/** Authenticated routes that legitimately write no audit row of their own (session management writes its own). */
export const AUDIT_EXEMPT = "dispatchly:auditExempt";
export const AuditExempt = () => SetMetadata(AUDIT_EXEMPT, true);
