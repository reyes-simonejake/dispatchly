import { AsyncLocalStorage } from "node:async_hooks";
import { Inject, Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { APP_CONFIG, type AppConfig } from "../config/config.module.js";
import { PrismaService } from "./prisma.service.js";
import { buildSessionSettings, type DbSessionContext, setLocalRoleSql, systemContext } from "./session-context.js";

export type Tx = Prisma.TransactionClient;

interface Store {
  tx: Tx;
  context: DbSessionContext;
}

/**
 * Runs work inside ONE Postgres transaction with the RLS session set. This is the only way feature code
 * should reach the database:
 *   1. SET LOCAL ROLE <DB_APP_ROLE>   (non-owner, no BYPASSRLS, even if DATABASE_URL logs in as a member)
 *   2. set_config('app.*', ..., true) (transaction-local: cannot leak across pooled connections), plus
 *      statement_timeout and idle_in_transaction_session_timeout = DB_TX_TIMEOUT_MS, so Postgres itself ends a
 *      runaway or abandoned transaction even if Prisma's client-side timeout does not stop the query (SEC-13)
 *   3. your queries, then COMMIT (or ROLLBACK on any throw)
 * Authenticated requests get this automatically (TenantTransactionInterceptor); use `db.tx` inside handlers.
 */
@Injectable()
export class DbContextService {
  private readonly als = new AsyncLocalStorage<Store>();

  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async run<T>(context: DbSessionContext, work: (tx: Tx) => Promise<T>): Promise<T> {
    if (this.als.getStore()) throw new Error("Nested DB context: reuse db.tx instead of opening another transaction");
    const s = buildSessionSettings(context);
    const roleSql = setLocalRoleSql(this.config.DB_APP_ROLE);
    const timeoutMs = String(this.config.DB_TX_TIMEOUT_MS);
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(roleSql);
        await tx.$executeRaw`SELECT set_config('app.company_id', ${s.companyId}, true),
          set_config('app.user_id', ${s.userId}, true),
          set_config('app.role', ${s.role}, true),
          set_config('app.city_ids', ${s.cityIds}, true),
          set_config('statement_timeout', ${timeoutMs}, true),
          set_config('idle_in_transaction_session_timeout', ${timeoutMs}, true)`;
        return this.als.run({ tx, context }, () => work(tx));
      },
      { timeout: this.config.DB_TX_TIMEOUT_MS, maxWait: 5_000 },
    );
  }

  /**
   * Work BEFORE a session exists: the login, refresh and public-intake lookups. Switches to the app role with the
   * statement and idle timeouts but sets NO `app.*` variable, so RLS sees no company and every table is closed;
   * only the SECURITY DEFINER functions the database exposes for exactly this purpose can be called (db handoff
   * 2026-12-07). The transaction handle is passed in and is NOT stored as the request context: `db.tx` stays
   * unavailable here on purpose. Never call a table query from this.
   */
  runPreSession<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    if (this.als.getStore()) throw new Error("Nested DB context: a pre-session lookup cannot run inside a request transaction");
    const roleSql = setLocalRoleSql(this.config.DB_APP_ROLE);
    const timeoutMs = String(this.config.DB_TX_TIMEOUT_MS);
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(roleSql);
        await tx.$executeRaw`SELECT set_config('statement_timeout', ${timeoutMs}, true),
          set_config('idle_in_transaction_session_timeout', ${timeoutMs}, true)`;
        return work(tx);
      },
      { timeout: this.config.DB_TX_TIMEOUT_MS, maxWait: 5_000 },
    );
  }

  /**
   * Every company id, for boot-time work that has no company yet (the SLA sweeper). Calls only
   * app_system_company_ids(), which refuses every role except SYSTEM; sets no app.company_id, so every table stays
   * closed. Never reachable from a request.
   */
  listCompanyIds(): Promise<string[]> {
    if (this.als.getStore()) throw new Error("Nested DB context: company listing cannot run inside a request transaction");
    const roleSql = setLocalRoleSql(this.config.DB_APP_ROLE);
    const timeoutMs = String(this.config.DB_TX_TIMEOUT_MS);
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(roleSql);
        await tx.$executeRaw`SELECT set_config('app.role', 'SYSTEM', true),
          set_config('statement_timeout', ${timeoutMs}, true),
          set_config('idle_in_transaction_session_timeout', ${timeoutMs}, true)`;
        const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT t.id::text AS id FROM app_system_company_ids() AS t(id)`;
        return rows.map((r) => r.id);
      },
      { timeout: this.config.DB_TX_TIMEOUT_MS, maxWait: 5_000 },
    );
  }

  /** Trusted server work for one company (webhooks, workers, public intake). Never call with a client-chosen company. */
  runAsSystem<T>(companyId: string, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.run(systemContext(companyId), work);
  }

  /**
   * ONE server-decided step that the caller's role may not write but that must commit or roll back WITH the caller's change, run as SYSTEM
   * inside the CURRENT transaction, then the caller's session is restored. Today only: carrying a quote's deposit onto the invoice a
   * CITY_MANAGER generates from that quote (payments are ADMIN/SYSTEM-write by RLS; the payments_guard trigger still only allows NULL ->
   * the invoice made from the payment's own quote). Never pass client input into `work` unchecked, never write audit rows inside it (the
   * audit policy needs the real actor), and do not add uses without a security review (a definer function should replace this; db handoff).
   */
  async asSystemInCurrentTransaction<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    const store = this.als.getStore();
    if (!store) throw new Error("No DB context");
    if (store.context.role === "SYSTEM") return work(store.tx);
    const tx = store.tx;
    const s = buildSessionSettings(store.context);
    const restore = () => tx.$executeRaw`SELECT set_config('app.role', ${s.role}, true), set_config('app.user_id', ${s.userId}, true), set_config('app.city_ids', ${s.cityIds}, true)`;
    await tx.$executeRaw`SELECT set_config('app.role', 'SYSTEM', true), set_config('app.user_id', '', true), set_config('app.city_ids', '', true)`;
    let result: T;
    try {
      result = await work(tx);
    } catch (err) {
      await restore().catch(() => undefined); // an aborted transaction rolls back anyway; never leave SYSTEM set while it is still usable
      throw err;
    }
    await restore();
    return result;
  }

  /** The current request transaction. Throws outside run(): there is no un-scoped database access. */
  get tx(): Tx {
    const store = this.als.getStore();
    if (!store) throw new Error("No DB context: the route must be authenticated or wrap work in runAsSystem()");
    return store.tx;
  }

  /** The session context of the current transaction (who the database thinks is calling). */
  get context(): DbSessionContext {
    const store = this.als.getStore();
    if (!store) throw new Error("No DB context");
    return store.context;
  }

  private inflightPing: Promise<boolean> | null = null;

  /**
   * Readiness probe: can we open a transaction and switch to the app role? Touches no tenant table.
   * Single-flight (SEC-13): concurrent callers share one probe, so the public /health/ready route can hold at
   * most ONE pooled connection however often it is hit.
   */
  ping(timeoutMs = 3_000): Promise<boolean> {
    this.inflightPing ??= this.probe(timeoutMs).finally(() => {
      this.inflightPing = null;
    });
    return this.inflightPing;
  }

  private async probe(timeoutMs: number): Promise<boolean> {
    const roleSql = setLocalRoleSql(this.config.DB_APP_ROLE);
    const probe = this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(roleSql);
        await tx.$queryRaw`SELECT 1`;
      },
      { timeout: timeoutMs, maxWait: timeoutMs },
    );
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("readiness probe timed out")), timeoutMs);
    });
    try {
      await Promise.race([probe, timeout]);
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
      probe.catch(() => undefined);
    }
  }
}
