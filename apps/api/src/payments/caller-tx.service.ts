import { Inject, Injectable } from "@nestjs/common";
import { PRINCIPAL_VALIDATOR, type PrincipalValidator } from "../auth/principal-validator.js";
import type { Principal } from "../auth/principal.js";
import { ProblemException } from "../common/problem-details.js";
import { DbContextService, type Tx } from "../db/db-context.service.js";
import { contextFromPrincipal } from "../db/session-context.js";

/** The caller as a request route sees them (the verified token and when it was issued). */
export interface Caller {
  principal: Principal;
  issuedAt: Date;
}

/**
 * For the money routes that must call a provider BETWEEN two transactions (pay link, cancel link, refund: docs/PAYMENTS.md §6, §7). They are
 * marked @NoTenantTransaction, so each step opens its own transaction here, as the caller (the same RLS session the interceptor would set),
 * and re-checks the token against the database first (SEC-10: a revoked user, a removed city or a role change is 401 `session_stale`).
 * Audit rows written inside `work` commit or roll back with it.
 */
@Injectable()
export class CallerTxService {
  constructor(
    private readonly db: DbContextService,
    @Inject(PRINCIPAL_VALIDATOR) private readonly validator: PrincipalValidator,
  ) {}

  run<T>(caller: Caller, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.db.run(contextFromPrincipal(caller.principal), async (tx) => {
      if (await this.validator.staleReason(caller.principal, caller.issuedAt)) {
        throw new ProblemException({ type: "about:blank", title: "Unauthorized", status: 401, detail: "Sign in to continue.", code: "session_stale" });
      }
      return work(tx);
    });
  }
}
