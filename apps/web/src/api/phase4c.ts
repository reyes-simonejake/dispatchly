/**
 * Phase 4c endpoints (packages/shared/src/payroll.ts, docs/PAYROLL.md section 7): commission rules, pay runs, statements,
 * a subcontractor's agreed amount, and "my pay". Same paths and shapes for the real API and the demo mock (mocks/phase4c.ts).
 */
import {
  MyPayStatement,
  NonNegativeMoney,
  Uuid,
  type ApprovePayStatementInput,
  type BuildPayRunInput,
  type CommissionRule,
  type CreateCommissionRuleInput,
  type EndCommissionRuleInput,
  type Paged,
  type PayAdjustmentInput,
  type PayRunDetail,
  type PayRunListQuery,
  type PayRunSummary,
  type PayStatementDetail,
  type SetPayoutInput,
} from "@dispatchly/shared";
import { z } from "zod";
import { contract, request } from "./client";

/**
 * TODO: replace with `JobPayout` from @dispatchly/shared once backend/phase4c-payroll-api merges.
 * `payoutMinor: null` = their standard per-job rate applies. `locked` = already on an approved statement.
 */
export const JobPayout = z.object({ userId: Uuid, userName: z.string(), payoutMinor: NonNegativeMoney.nullable(), locked: z.boolean() });
export type JobPayout = z.infer<typeof JobPayout>;

export const MY_PAY_PAGE_SIZE = 12;

type Opts = { signal?: AbortSignal };
const id = encodeURIComponent;
/** Money changes must end one way or another, or a dialog waiting on one could never be closed. */
const TIMEOUT_MS = 45_000;
const post = (body: unknown = {}, headers?: Record<string, string>): RequestInit => ({
  method: "POST",
  signal: AbortSignal.timeout(TIMEOUT_MS),
  body: JSON.stringify(body),
  ...(headers ? { headers } : {}),
});
const qs = (params: object) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : "";
};

export const p4c = {
  rules: {
    list: ({ signal }: Opts = {}) => request<CommissionRule[]>(contract("/commission-rules"), { signal }),
    create: (input: CreateCommissionRuleInput) => request<CommissionRule>(contract("/commission-rules"), post(input)),
    end: (ruleId: string, input: EndCommissionRuleInput) => request<CommissionRule>(contract(`/commission-rules/${id(ruleId)}/end`), post(input)),
  },
  runs: {
    list: (filters: Partial<PayRunListQuery>, { signal }: Opts = {}) => request<Paged<PayRunSummary>>(contract(`/pay-runs${qs(filters)}`), { signal }),
    get: (runId: string, { signal }: Opts = {}) => request<PayRunDetail>(contract(`/pay-runs/${id(runId)}`), { signal }),
    build: (input: BuildPayRunInput) => request<PayRunDetail>(contract("/pay-runs"), post(input)),
  },
  statements: {
    get: (statementId: string, { signal }: Opts = {}) => request<PayStatementDetail>(contract(`/pay-statements/${id(statementId)}`), { signal }),
    addAdjustment: (statementId: string, input: PayAdjustmentInput, key: string) =>
      request<PayStatementDetail>(contract(`/pay-statements/${id(statementId)}/adjustments`), post(input, { "Idempotency-Key": key })),
    removeAdjustment: (statementId: string, lineId: string) =>
      request<PayStatementDetail>(contract(`/pay-statements/${id(statementId)}/adjustments/${id(lineId)}`), { method: "DELETE", signal: AbortSignal.timeout(TIMEOUT_MS) }),
    approve: (statementId: string, input: ApprovePayStatementInput) => request<PayStatementDetail>(contract(`/pay-statements/${id(statementId)}/approve`), post(input)),
    markPaid: (statementId: string) => request<PayStatementDetail>(contract(`/pay-statements/${id(statementId)}/mark-paid`), post()),
  },
  payouts: {
    list: (jobId: string, { signal }: Opts = {}) => request<JobPayout[]>(contract(`/jobs/${id(jobId)}/payouts`), { signal }),
    set: (jobId: string, userId: string, input: SetPayoutInput) =>
      request<JobPayout>(contract(`/jobs/${id(jobId)}/assignments/${id(userId)}/payout`), { method: "PUT", signal: AbortSignal.timeout(TIMEOUT_MS), body: JSON.stringify(input) }),
  },
  /** Parsed with the strict schema: an answer carrying a rate, a base or a price is refused, never shown. */
  mine: async (page: number, { signal }: Opts = {}) =>
    z.array(MyPayStatement).parse(await request<unknown>(contract(`/me/pay-statements${qs({ page, pageSize: MY_PAY_PAGE_SIZE })}`), { signal })),
};
