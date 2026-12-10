import { Injectable } from "@nestjs/common";
import type { AuditAction } from "@dispatchly/shared";
import { Prisma } from "@prisma/client";
import { DbContextService } from "./db-context.service.js";

export interface AuditEntry {
  action: AuditAction;
  /** Table/entity name, e.g. "lead". */
  entity: string;
  entityId: string;
  cityId?: string | null;
  /** Snapshots. Keep them to the changed business fields; never include secrets (password hashes, tokens). */
  before?: Prisma.InputJsonValue;
  after?: Prisma.InputJsonValue;
  /** Required for OVERRIDE (manual routing overrides etc.). */
  reason?: string;
}

/**
 * Writes audit rows in the SAME transaction as the change (db handoff point 4): if the change rolls back, so does
 * its audit row. audit_logs is append-only (no UPDATE/DELETE grant); actor and company come from the DB context
 * (RLS requires the actor to be the session user, or NULL under SYSTEM; so SYSTEM rows name the person in entityId/after).
 */
@Injectable()
export class AuditService {
  /** How many audit rows each open transaction has written, so the AuditInterceptor can see whether a mutation was recorded. */
  private readonly written = new WeakMap<object, number>();

  constructor(private readonly db: DbContextService) {}

  /** Audit rows written so far in the current transaction. */
  countInCurrentTx(): number {
    return this.written.get(this.db.tx) ?? 0;
  }

  async record(entry: AuditEntry): Promise<void> {
    if (entry.action === "OVERRIDE" && !entry.reason?.trim()) throw new Error("An OVERRIDE audit entry needs a reason");
    const ctx = this.db.context;
    await this.db.tx.auditLog.create({
      data: {
        companyId: ctx.companyId,
        actorId: ctx.userId,
        cityId: entry.cityId ?? null,
        action: entry.action,
        entity: entry.entity,
        entityId: entry.entityId,
        before: entry.before ?? Prisma.DbNull,
        after: entry.after ?? Prisma.DbNull,
        reason: entry.reason ?? null,
      },
      select: { id: true },
    });
    this.written.set(this.db.tx, this.countInCurrentTx() + 1);
  }
}
