/**
 * Dashboards and ad results (packages/shared/src/insights.ts, docs/INSIGHTS.md). Same paths and shapes for the real API
 * and the demo mock (mocks/insights.ts).
 */
import type {
  CampaignReport,
  ConversionExportQuery,
  ConversionRow,
  ImportAdSpendInput,
  ImportAdSpendResult,
  InsightOverview,
  InsightQuery,
  MoneyInsightQuery,
  MoneyReport,
  OperationsReport,
} from "@dispatchly/shared";
import { contract, request } from "./client";

type Opts = { signal?: AbortSignal };
const qs = (params: object) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : "";
};
const get = <T>(path: string, { signal }: Opts = {}) => request<T>(contract(`/insights/${path}`), { signal });

export const insights = {
  overview: (q: InsightQuery, opts?: Opts) => get<InsightOverview>(`overview${qs(q)}`, opts),
  campaigns: (q: InsightQuery, opts?: Opts) => get<CampaignReport>(`campaigns${qs(q)}`, opts),
  operations: (q: InsightQuery, opts?: Opts) => get<OperationsReport>(`operations${qs(q)}`, opts),
  money: (q: MoneyInsightQuery, opts?: Opts) => get<MoneyReport>(`money${qs(q)}`, opts),
  /** One part of a file: at most AD_SPEND_IMPORT_MAX_ROWS rows, all or none. */
  importAdSpend: (input: ImportAdSpendInput) =>
    request<ImportAdSpendResult>(contract("/insights/ad-spend/import"), { method: "POST", signal: AbortSignal.timeout(45_000), body: JSON.stringify(input) }),
  conversions: (q: ConversionExportQuery, opts?: Opts) => get<ConversionRow[]>(`conversions${qs(q)}`, opts),
};
