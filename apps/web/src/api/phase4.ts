/**
 * Phase 4a contract endpoints (packages/shared/src/invoice.ts): invoices. Managers only (ADMIN, CITY_MANAGER).
 * The same paths and shapes are served by the real API and by the demo mock (mocks/phase4.ts).
 */
import type { CreateInvoiceFromJobInput, Invoice, InvoiceDetail, Paged, SendInvoiceInput, VoidInvoiceInput } from "@dispatchly/shared";
import { contract, request } from "./client";

type Opts = { signal?: AbortSignal };
const id = encodeURIComponent;
const post = (body: unknown = {}): RequestInit => ({ method: "POST", body: JSON.stringify(body) });
const qs = (params: Record<string, string | number | boolean | null | undefined>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : "";
};

/** The list is read whole (100 a page) up to a cap, then filtered by tab and city and paged on screen. Search is the server's (`q`). */
export const INVOICE_CAP = 500;

export const p4 = {
  invoices: {
    list: async (params: { q?: string; cityId?: string | null; customerId?: string; jobId?: string; status?: string; overdue?: boolean }, { signal }: Opts = {}): Promise<Paged<Invoice>> => {
      const page = (n: number) => request<Paged<Invoice>>(contract(`/invoices${qs({ ...params, page: n, pageSize: 100 })}`), { signal });
      const first = await page(1);
      const pages = Math.ceil(Math.min(first.total, INVOICE_CAP) / 100);
      const rest = await Promise.all(Array.from({ length: Math.max(0, pages - 1) }, (_, i) => page(i + 2)));
      return { items: [first, ...rest].flatMap((p) => p.items), total: first.total };
    },
    get: (invoiceId: string, { signal }: Opts = {}) => request<InvoiceDetail>(contract(`/invoices/${id(invoiceId)}`), { signal }),
    create: (input: CreateInvoiceFromJobInput) => request<InvoiceDetail>(contract("/invoices"), post(input)),
    send: (invoiceId: string, input: SendInvoiceInput) => request<InvoiceDetail>(contract(`/invoices/${id(invoiceId)}/send`), post(input)),
    void: (invoiceId: string, input: VoidInvoiceInput) => request<InvoiceDetail>(contract(`/invoices/${id(invoiceId)}/void`), post(input)),
  },
};
