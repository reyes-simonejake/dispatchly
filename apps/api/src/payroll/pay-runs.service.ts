import { Injectable, Logger } from "@nestjs/common";
import {
  type ApprovePayStatementInput,
  type BuildPayRunInput,
  type JobPayout,
  MyPayStatement,
  type PageQuery,
  type PayAdjustmentInput,
  type Paged,
  type PayRunDetail,
  type PayRunListQuery,
  type PayRunSummary,
  type PayStatementDetail,
  type SetPayoutInput,
  Uuid,
} from "@dispatchly/shared";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { canAccessCity, type Principal } from "../auth/principal.js";
import { extractSqlState } from "../common/db-errors.js";
import { describeForLog, ProblemException } from "../common/problem-details.js";
import { DbContextService, type Tx } from "../db/db-context.service.js";
import { type Caller, CallerTxService } from "../payments/caller-tx.service.js";
import { idempotencyKeyReused, requestHash } from "../payments/request-hash.js";
import { canActOnStatement, type PayPerson, STATEMENT_INCLUDE, toRunSummary, toStatementDetail, toStatementSummary, toWarning } from "./pay-mapper.js";

export const PAY_ADJUSTMENT_ROUTE = "/pay-statements/{id}/adjustments";
const PAY_RUN_CHANGED = "PC006";

const notFound = (what: string) =>
  new ProblemException({ type: "about:blank", title: "Not Found", status: 404, detail: `The ${what} does not exist or you cannot access it.`, code: "not_found" });
const forbidden = (code: string, detail: string) => new ProblemException({ type: "about:blank", title: "Forbidden", status: 403, detail, code });

const BuildResult = z.object({ payRunId: Uuid, created: z.boolean() });

/**
 * Pay runs, statements and subcontractor amounts (docs/PAYROLL.md §4 to §7). The database functions `app_pay_*` do all the work: they check
 * who is asking, lock the city, work out every amount and write the audit row. The API sends only an adjustment, an agreed amount, or the
 * total the approver saw. Reads are plain SELECTs under RLS.
 */
@Injectable()
export class PayRunsService {
  private readonly log = new Logger(PayRunsService.name);

  constructor(
    private readonly db: DbContextService,
    private readonly callerTx: CallerTxService,
  ) {}

  // ───── runs ─────

  async build(input: BuildPayRunInput, principal: Principal): Promise<{ created: boolean; run: PayRunDetail }> {
    const { payRunId, created } = await this.callBuild(this.db.tx, input.cityId, input.periodStart);
    return { created, run: await this.getRun(payRunId, principal) };
  }

  private async callBuild(tx: Tx, cityId: string, periodStart: string): Promise<z.infer<typeof BuildResult>> {
    const rows = await tx.$queryRaw<Array<{ r: unknown }>>`SELECT app_pay_run_build(${cityId}::uuid, ${periodStart}::date) AS r`;
    return BuildResult.parse(rows[0]?.r);
  }

  async listRuns(query: PayRunListQuery, principal: Principal): Promise<Paged<PayRunSummary>> {
    const where: Prisma.PayRunWhereInput = {
      AND: [principal.role === "ADMIN" ? {} : { cityId: { in: [...principal.cityIds] } }, query.cityId ? { cityId: query.cityId } : {}, query.status ? { status: query.status } : {}],
    };
    const tx = this.db.tx;
    const [rows, total] = await Promise.all([
      tx.payRun.findMany({ where, orderBy: [{ periodStart: "desc" }, { cityId: "asc" }], skip: (query.page - 1) * query.pageSize, take: query.pageSize }),
      tx.payRun.count({ where }),
    ]);
    const sums = await tx.payStatement.groupBy({ by: ["payRunId"], where: { payRunId: { in: rows.map((r) => r.id) } }, _count: { _all: true }, _sum: { payoutMinor: true } });
    const byRun = new Map(sums.map((s) => [s.payRunId, s]));
    return { items: rows.map((r) => toRunSummary(r, byRun.get(r.id)?._count._all ?? 0, byRun.get(r.id)?._sum.payoutMinor ?? 0)), total };
  }

  async getRun(id: string, principal: Principal): Promise<PayRunDetail> {
    const tx = this.db.tx;
    const run = await tx.payRun.findFirst({ where: { id }, include: { statements: true, warnings: { include: { job: { select: { reference: true } } }, orderBy: [{ kind: "asc" }, { jobId: "asc" }], take: 500 } } });
    if (!run || !canAccessCity(principal, run.cityId)) throw notFound("pay run");
    const [people, jobs] = await Promise.all([
      this.people(tx, run.statements.map((s) => s.userId)),
      tx.payLine.groupBy({ by: ["statementId"], where: { statement: { payRunId: id }, jobId: { not: null } }, _count: { _all: true } }), // one line per job on a statement
    ]);
    const jobCount = new Map(jobs.map((j) => [j.statementId, j._count._all]));
    const statements = run.statements
      .map((s) => toStatementSummary(s, people.get(s.userId), jobCount.get(s.id) ?? 0, principal))
      .sort((a, b) => a.userName.localeCompare(b.userName) || (a.id < b.id ? -1 : 1));
    return { ...toRunSummary(run, statements.length, statements.reduce((sum, s) => sum + s.payoutMinor, 0)), statements, warnings: run.warnings.map(toWarning) };
  }

  // ───── statements ─────

  async getStatement(id: string, principal: Principal): Promise<PayStatementDetail> {
    const tx = this.db.tx;
    const row = await tx.payStatement.findFirst({ where: { id }, include: STATEMENT_INCLUDE });
    if (!row || !canAccessCity(principal, row.cityId)) throw notFound("pay statement");
    const people = await this.people(tx, [row.userId]);
    return toStatementDetail(row, people.get(row.userId), principal);
  }

  async addAdjustment(id: string, input: PayAdjustmentInput, idempotencyKey: string, principal: Principal): Promise<PayStatementDetail> {
    const tx = this.db.tx;
    await this.assertCanAct(tx, id, principal);
    const hash = requestHash("POST", PAY_ADJUSTMENT_ROUTE, id, input);
    await tx.$queryRaw`SELECT app_pay_adjustment_add(${id}::uuid, ${input.amountMinor}::integer, ${input.reason}, ${idempotencyKey}, ${hash}) AS r`.catch((err: unknown) => {
      // The same key at the same moment on another city's statement (no shared lock): same answer as any other reuse (SEC-81).
      throw extractSqlState(err) === "23505" ? idempotencyKeyReused() : err;
    });
    return this.getStatement(id, principal);
  }

  async removeAdjustment(id: string, lineId: string, principal: Principal): Promise<PayStatementDetail> {
    const tx = this.db.tx;
    await this.assertCanAct(tx, id, principal);
    if (!(await tx.payLine.findFirst({ where: { id: lineId, statementId: id }, select: { id: true } }))) throw notFound("adjustment");
    await tx.$queryRaw`SELECT app_pay_adjustment_remove(${lineId}::uuid) AS r`;
    return this.getStatement(id, principal);
  }

  /**
   * Approving recalculates first. When the total is no longer what the approver saw, that recalculation rolls back with the refusal and the
   * stored draft would stay out of date, so the draft is rebuilt in a SECOND transaction before the 409 goes out. Hence no request transaction.
   */
  async approve(id: string, input: ApprovePayStatementInput, caller: Caller): Promise<PayStatementDetail> {
    let run: { cityId: string; periodStart: string } | undefined;
    try {
      return await this.callerTx.run(caller, async (tx) => {
        const s = await this.assertCanAct(tx, id, caller.principal);
        run = { cityId: s.cityId, periodStart: s.payRun.periodStart.toISOString().slice(0, 10) };
        await tx.$queryRaw`SELECT app_pay_statement_approve(${id}::uuid, ${input.expectedNetMinor}::integer) AS r`;
        return this.getStatement(id, caller.principal);
      });
    } catch (err) {
      if (run && extractSqlState(err) === PAY_RUN_CHANGED) {
        const { cityId, periodStart } = run;
        // Best effort: the approver must hear "it changed" even if another request got to the draft first.
        await this.callerTx.run(caller, (tx) => this.callBuild(tx, cityId, periodStart)).catch((e: unknown) => {
          this.log.warn({ msg: "draft not rebuilt after pay_run_changed", ...describeForLog(e) });
        });
      }
      throw err;
    }
  }

  async markPaid(id: string, principal: Principal): Promise<PayStatementDetail> {
    const tx = this.db.tx;
    await this.assertCanAct(tx, id, principal);
    await tx.$queryRaw`SELECT app_pay_statement_mark_paid(${id}::uuid) AS r`;
    return this.getStatement(id, principal);
  }

  /** A clear 404 or 403 before the database function, whose one refusal ("not allowed") covers both. The function checks it all again. */
  private async assertCanAct(tx: Tx, id: string, principal: Principal) {
    const s = await tx.payStatement.findFirst({ where: { id }, select: { userId: true, role: true, cityId: true, payRun: { select: { periodStart: true } } } });
    if (!s || !canAccessCity(principal, s.cityId)) throw notFound("pay statement");
    if (s.userId === principal.userId) throw forbidden("pay_statement_own", "You cannot change, approve or pay your own pay. Ask another manager or an admin.");
    if (!canActOnStatement(principal, s, (await this.people(tx, [s.userId])).get(s.userId))) throw forbidden("forbidden", "Only an admin can change, approve or pay a manager's pay.");
    return s;
  }

  private async people(tx: Tx, ids: string[]): Promise<Map<string, PayPerson>> {
    const rows = await tx.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, role: true } });
    return new Map(rows.map((u) => [u.id, u]));
  }

  // ───── subcontractor amounts ─────

  async listPayouts(jobId: string, principal: Principal): Promise<JobPayout[]> {
    const tx = this.db.tx;
    const job = await tx.job.findFirst({
      where: { id: jobId, deletedAt: null },
      select: { cityId: true, assignments: { where: { user: { role: "SUBCONTRACTOR" } }, select: { userId: true, payoutMinor: true } } },
    });
    if (!job || !canAccessCity(principal, job.cityId)) throw notFound("job");
    return this.toPayouts(tx, jobId, job.assignments);
  }

  async setPayout(jobId: string, userId: string, input: SetPayoutInput): Promise<JobPayout> {
    const tx = this.db.tx;
    await tx.$queryRaw`SELECT app_job_payout_set(${jobId}::uuid, ${userId}::uuid, ${input.payoutMinor}::integer) AS r`;
    const [payout] = await this.toPayouts(tx, jobId, [{ userId, payoutMinor: input.payoutMinor }]);
    return payout!;
  }

  private async toPayouts(tx: Tx, jobId: string, rows: Array<{ userId: string; payoutMinor: number | null }>): Promise<JobPayout[]> {
    const [people, approved] = await Promise.all([
      this.people(tx, rows.map((r) => r.userId)),
      tx.payLine.findMany({ where: { jobId, kind: { in: ["SUBCONTRACTOR_PAYOUT", "CORRECTION"] }, statement: { status: { not: "DRAFT" } } }, select: { userId: true } }),
    ]);
    const locked = new Set(approved.map((l) => l.userId));
    return rows
      .map((r) => ({ userId: r.userId, userName: people.get(r.userId)?.name ?? "Former team member", payoutMinor: r.payoutMinor, locked: locked.has(r.userId) }))
      .sort((a, b) => a.userName.localeCompare(b.userName) || (a.userId < b.userId ? -1 : 1));
  }

  // ───── my pay ─────

  /**
   * The caller's own approved statements (plus the city's name), ONLY through `app_my_pay_statements`: the tables hold more than the person may see (rate, base,
   * customer price). The strict schema fails closed if the function ever returned an extra field.
   */
  async myStatements(query: PageQuery): Promise<MyPayStatement[]> {
    const offset = (query.page - 1) * query.pageSize;
    const tx = this.db.tx;
    const rows = await tx.$queryRaw<Array<{ r: { id: string } }>>`SELECT t.r FROM app_my_pay_statements(NULL::uuid, ${query.pageSize}::integer, ${offset}::integer) AS t(r)`;
    // Only the city id comes from the table. Names are read apart: RLS hides a city the person has left.
    const cityOf = new Map((await tx.payStatement.findMany({ where: { id: { in: rows.map((row) => row.r.id) } }, select: { id: true, cityId: true } })).map((s) => [s.id, s.cityId]));
    const names = new Map((await tx.city.findMany({ where: { id: { in: [...cityOf.values()] } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));
    return rows.map((row) => MyPayStatement.parse({ ...row.r, cityName: names.get(cityOf.get(row.r.id) ?? "") ?? null }));
  }
}
