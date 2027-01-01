/**
 * Demo versions of the Phase 4c endpoints (docs/PAYROLL.md section 7), with the contract's shapes and refusals: the same
 * roles, city scope, "never your own pay", frozen lines and locked amounts. The sums are in pay-engine.ts.
 */
import {
  ApprovePayStatementInput,
  BuildPayRunInput,
  COMMISSION_RULE_READ_ROLES,
  COMMISSION_RULE_WRITE_ROLES,
  commissionRulesOverlap,
  CreateCommissionRuleInput,
  EndCommissionRuleInput,
  IdempotencyKey,
  MY_PAY_ROLES,
  PAY_RUN_ROLES,
  PayAdjustmentInput,
  PayRunListQuery,
  SetPayoutInput,
  statementTotals,
  type MyPayStatement,
} from "@dispatchly/shared";
import { http, HttpResponse } from "msw";
import type { z } from "zod";
import { getDb } from "./db";
import { guarded, type Ctx, type Params } from "./guard";
import {
  approve,
  assertCanAct,
  buildRun,
  detailOf,
  findStatement,
  getPay,
  isLocked,
  nameOf,
  PayError,
  resetPay,
  roleOf,
  runDetailOf,
  runSummaryOf,
  savePay,
  setPayout,
  uid,
  type PayState,
} from "./pay-engine";
import { getP3 } from "./phase3-data";

export { resetPay };

type Roles = Ctx["persona"]["role"][];
const roles = (list: readonly string[]) => [...list] as Roles;
const issue = (status: number, code: string, detail: string, extra: Record<string, unknown> = {}) => HttpResponse.json({ status, title: detail, detail, code, ...extra }, { status });
const notFound = () => issue(404, "not_found", "We couldn’t find that. It may belong to another city or it may have been removed.");

const ANY_UUID = "00000000-0000-4000-8000-000000000000";
/** The demo's city and service ids are readable words, not UUIDs: they are checked for existence instead, the rest by the contract. */
async function read<T>(schema: z.ZodType<T>, request: Request, ids: readonly string[] = []): Promise<T> {
  const body = (await request.json().catch(() => undefined)) as Record<string, unknown> | undefined;
  const stood = ids.filter((k) => typeof body?.[k] === "string");
  const parsed = schema.safeParse(stood.length ? { ...body, ...Object.fromEntries(stood.map((k) => [k, ANY_UUID])) } : body);
  if (parsed.success) return { ...parsed.data, ...Object.fromEntries(stood.map((k) => [k, body?.[k]])) } as T;
  const first = parsed.error.issues[0];
  throw new PayError(400, "validation_failed", first?.message ?? "Check the form.", { errors: [{ path: first?.path.join(".") ?? "", message: first?.message ?? "" }] });
}

/** Runs one handler against the pay records and saves them, turning a refusal into the API's problem body. */
function pay(allowed: readonly string[], handler: (state: PayState, ctx: Ctx, request: Request, params: Params) => Response | Promise<Response>) {
  return guarded(roles(allowed), async (ctx, request, params) => {
    const state = getPay();
    try {
      return await handler(state, ctx, request, params);
    } catch (error) {
      if (error instanceof PayError) return issue(error.status, error.code, error.message, error.extra);
      throw error;
    } finally {
      // A refused approval still leaves the draft recalculated, as the API does.
      savePay();
    }
  });
}

const jobInScope = (ctx: Ctx, id: unknown) => {
  const job = getDb().jobs.find((j) => j.id === id && (ctx.persona.cityId === null || j.cityId === ctx.persona.cityId));
  if (!job) throw new PayError(404, "not_found", "We couldn’t find that job.");
  return job;
};
const partnersOn = (jobId: string, assigneeId: string | null) => [...new Set([assigneeId, ...(getP3().extraCrew[jobId] ?? [])])].filter((u): u is string => !!u && roleOf(u) === "SUBCONTRACTOR");
const payoutOf = (state: PayState, jobId: string, userId: string) => ({ userId, userName: nameOf(userId), payoutMinor: state.payouts[`${jobId}|${userId}`] ?? null, locked: isLocked(state, jobId, userId) });

function myStatements(state: PayState, userId: string): MyPayStatement[] {
  return state.statements
    .filter((s) => s.userId === userId && s.status !== "DRAFT")
    .flatMap((s) => {
      const run = state.runs.find((r) => r.id === s.payRunId);
      if (!run || !s.number || !s.approvedAt) return [];
      const lines = state.lines
        .filter((l) => l.statementId === s.id)
        .map((l) => {
          const job = getDb().jobs.find((j) => j.id === l.jobId);
          return {
            kind: l.kind,
            amountMinor: l.amountMinor,
            jobReference: job?.reference ?? null,
            serviceName: job ? (getDb().services.find((x) => x.id === job.serviceId)?.name ?? null) : null,
            completedAt: job ? (state.facts[job.id]?.doneAt ?? job.endsAt) : null,
            reason: l.kind === "ADJUSTMENT" ? l.reason : null,
          };
        })
        .sort((a, b) => (a.completedAt ?? "9").localeCompare(b.completedAt ?? "9"));
      const { netMinor, payoutMinor } = statementTotals(lines.map((l) => l.amountMinor));
      return [{ id: s.id, number: s.number, status: s.status as "APPROVED" | "PAID", currency: "PHP" as const, periodStart: run.periodStart, periodEnd: run.periodEnd, cityName: getDb().cities.find((c) => c.id === run.cityId)?.name ?? null, lines, netMinor, payoutMinor, approvedAt: s.approvedAt, paidAt: s.paidAt }];
    })
    .sort((a, b) => b.periodStart.localeCompare(a.periodStart));
}

export const phase4cHandlers = [
  http.get("/api/v1/commission-rules", pay(COMMISSION_RULE_READ_ROLES, (state, ctx) => HttpResponse.json(ctx.scenario === "empty" ? [] : state.rules))),

  http.post(
    "/api/v1/commission-rules",
    pay(COMMISSION_RULE_WRITE_ROLES, async (state, _ctx, request) => {
      const input = await read(CreateCommissionRuleInput, request, ["serviceId"]);
      if (input.serviceId !== null && !getDb().services.some((x) => x.id === input.serviceId)) return notFound();
      if (Date.parse(input.effectiveFrom) < Date.now() - 5 * 60_000) throw new PayError(422, "commission_rule_backdated", "A rule can’t start in the past.");
      const rule = { id: uid("rule"), rateBps: null, flatMinor: null, tiers: null, ...input, effectiveTo: null, used: false };
      if (state.rules.some((r) => commissionRulesOverlap(r, rule))) throw new PayError(409, "commission_rule_overlap", "There is already a rule for that in this time.");
      state.rules.push(rule);
      return HttpResponse.json(rule, { status: 201 });
    }),
  ),

  http.post(
    "/api/v1/commission-rules/:id/end",
    pay(COMMISSION_RULE_WRITE_ROLES, async (state, _ctx, request, params) => {
      const { effectiveTo } = await read(EndCommissionRuleInput, request);
      const rule = state.rules.find((r) => r.id === params.id);
      if (!rule) return notFound();
      if (Date.parse(effectiveTo) < Date.now() - 5 * 60_000) throw new PayError(422, "commission_rule_backdated", "A rule can’t stop in the past.");
      if (rule.effectiveTo !== null && Date.parse(rule.effectiveTo) <= Date.now()) throw new PayError(409, "commission_rule_locked", "This rule has already ended.");
      if (Date.parse(effectiveTo) <= Date.parse(rule.effectiveFrom)) throw new PayError(400, "validation_failed", "It has to stop after it starts.");
      rule.effectiveTo = effectiveTo;
      return HttpResponse.json(rule);
    }),
  ),

  http.get(
    "/api/v1/pay-runs",
    pay(PAY_RUN_ROLES, (state, ctx, request) => {
      const { cityId, ...rest } = Object.fromEntries(new URL(request.url).searchParams);
      const query = { ...PayRunListQuery.parse(rest), cityId };
      const rows =
        ctx.scenario === "empty"
          ? []
          : state.runs
              .filter((r) => (ctx.cityId === null || r.cityId === ctx.cityId) && (!query.cityId || r.cityId === query.cityId))
              .map((r) => runSummaryOf(state, r))
              .filter((r) => r.statementCount > 0 && (!query.status || r.status === query.status))
              .sort((a, b) => b.periodStart.localeCompare(a.periodStart) || a.cityId.localeCompare(b.cityId));
      return HttpResponse.json({ items: rows.slice((query.page - 1) * query.pageSize, query.page * query.pageSize), total: rows.length });
    }),
  ),

  http.get(
    "/api/v1/pay-runs/:id",
    pay(PAY_RUN_ROLES, (state, ctx, _request, params) => {
      const run = state.runs.find((r) => r.id === params.id && (ctx.persona.cityId === null || r.cityId === ctx.persona.cityId));
      return run ? HttpResponse.json(runDetailOf(state, run, ctx.persona)) : notFound();
    }),
  ),

  http.post(
    "/api/v1/pay-runs",
    pay(PAY_RUN_ROLES, async (state, ctx, request) => {
      const input = await read(BuildPayRunInput, request, ["cityId"]);
      if (!getDb().cities.some((c) => c.id === input.cityId) || (ctx.persona.cityId !== null && ctx.persona.cityId !== input.cityId)) return notFound();
      const { run, created } = buildRun(state, input.cityId, input.periodStart);
      return HttpResponse.json(runDetailOf(state, run, ctx.persona), { status: created ? 201 : 200 });
    }),
  ),

  http.get("/api/v1/pay-statements/:id", pay(PAY_RUN_ROLES, (state, ctx, _request, params) => HttpResponse.json(detailOf(state, String(params.id), ctx.persona)))),

  http.post(
    "/api/v1/pay-statements/:id/adjustments",
    pay(PAY_RUN_ROLES, async (state, ctx, request, params) => {
      const idempotencyKey = IdempotencyKey.safeParse(request.headers.get("idempotency-key"));
      if (!idempotencyKey.success) throw new PayError(428, "idempotency_key_required", "This needs an Idempotency-Key.");
      const input = await read(PayAdjustmentInput, request);
      const { statement } = findStatement(state, String(params.id), ctx.persona.cityId);
      assertCanAct(ctx.persona, statement.userId);
      const hash = JSON.stringify([statement.id, input]);
      const used = state.keys[idempotencyKey.data];
      if (used && used.hash !== hash) throw new PayError(422, "idempotency_key_reused", "That was already used for something else.");
      if (!used) {
        if (statement.status !== "DRAFT") throw new PayError(409, "pay_statement_invalid_transition", "Only a draft can be changed.");
        state.keys[idempotencyKey.data] = { statementId: statement.id, hash };
        state.lines.push({ id: uid("line"), statementId: statement.id, kind: "ADJUSTMENT", amountMinor: input.amountMinor, jobId: null, basis: null, reason: input.reason, createdByName: ctx.persona.name });
      }
      return HttpResponse.json(detailOf(state, statement.id, ctx.persona), { status: 201 });
    }),
  ),

  http.delete(
    "/api/v1/pay-statements/:id/adjustments/:lineId",
    pay(PAY_RUN_ROLES, (state, ctx, _request, params) => {
      const { statement } = findStatement(state, String(params.id), ctx.persona.cityId);
      assertCanAct(ctx.persona, statement.userId);
      if (statement.status !== "DRAFT") throw new PayError(409, "pay_statement_invalid_transition", "Only a draft can be changed.");
      const line = state.lines.find((l) => l.id === params.lineId && l.statementId === statement.id && l.kind === "ADJUSTMENT");
      if (!line) return notFound();
      state.lines.splice(state.lines.indexOf(line), 1);
      return HttpResponse.json(detailOf(state, statement.id, ctx.persona));
    }),
  ),

  http.post(
    "/api/v1/pay-statements/:id/approve",
    pay(PAY_RUN_ROLES, async (state, ctx, request, params) => {
      const { expectedNetMinor } = await read(ApprovePayStatementInput, request);
      approve(state, String(params.id), ctx.persona, expectedNetMinor);
      return HttpResponse.json(detailOf(state, String(params.id), ctx.persona));
    }),
  ),

  http.post(
    "/api/v1/pay-statements/:id/mark-paid",
    pay(PAY_RUN_ROLES, (state, ctx, _request, params) => {
      const { statement } = findStatement(state, String(params.id), ctx.persona.cityId);
      assertCanAct(ctx.persona, statement.userId);
      if (statement.status !== "APPROVED") throw new PayError(409, "pay_statement_invalid_transition", "Only approved pay can be marked paid.");
      statement.status = "PAID";
      statement.paidAt = new Date().toISOString();
      return HttpResponse.json(detailOf(state, statement.id, ctx.persona));
    }),
  ),

  http.get(
    "/api/v1/jobs/:id/payouts",
    pay(PAY_RUN_ROLES, (state, ctx, _request, params) => {
      const job = jobInScope(ctx, params.id);
      return HttpResponse.json(partnersOn(job.id, job.assigneeId).map((u) => payoutOf(state, job.id, u)));
    }),
  ),

  http.put(
    "/api/v1/jobs/:id/assignments/:userId/payout",
    pay(PAY_RUN_ROLES, async (state, ctx, request, params) => {
      const { payoutMinor } = await read(SetPayoutInput, request);
      const job = jobInScope(ctx, params.id);
      const userId = String(params.userId);
      if (!partnersOn(job.id, job.assigneeId).includes(userId)) return notFound();
      setPayout(state, job, userId, payoutMinor, ctx.persona);
      return HttpResponse.json(payoutOf(state, job.id, userId));
    }),
  ),

  http.get(
    "/api/v1/me/pay-statements",
    pay(MY_PAY_ROLES, (state, ctx, request) => {
      const q = new URL(request.url).searchParams;
      const page = Math.max(1, Number(q.get("page")) || 1);
      const size = Math.min(100, Math.max(1, Number(q.get("pageSize")) || 25));
      const mine = ctx.scenario === "empty" ? [] : myStatements(state, ctx.persona.id);
      return HttpResponse.json(mine.slice((page - 1) * size, page * size));
    }),
  ),
];
