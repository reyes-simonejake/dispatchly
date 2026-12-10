/**
 * The contract endpoints (packages/shared): sign-in, public booking, lead inbox and customers.
 * The same paths and shapes are served by the real API and by the demo mock (mocks/contract.ts).
 */
import type {
  CreateCustomerInput,
  CustomerDetail,
  Customer,
  CustomerNote,
  FindOrCreateCustomerResult,
  InboxLead,
  LeadDetail,
  LoginInput,
  LoginResponse,
  MergeCustomersInput,
  MergeCustomersResult,
  Paged,
  PublicLeadReceipt,
  ReassignLeadInput,
  TimelineItem,
} from "@dispatchly/shared";
import { contract, getRefreshToken, request, setTokens } from "./client";
import type { Reference } from "./types";

type Opts = { signal?: AbortSignal };
const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });
const id = encodeURIComponent;

/** Lists are filtered and sorted in the browser, so fetch every page, up to this many rows. */
export const LIST_CAP = 1000;

async function everyPage<T>(path: string, cityId: string | null, signal?: AbortSignal): Promise<Paged<T>> {
  const page = (n: number) => {
    const q = new URLSearchParams({ page: String(n), pageSize: "100" });
    if (cityId) q.set("cityId", cityId);
    return request<Paged<T>>(contract(`${path}?${q}`), { signal });
  };
  const first = await page(1);
  const pages = Math.ceil(Math.min(first.total, LIST_CAP) / 100);
  const rest = await Promise.all(Array.from({ length: Math.max(0, pages - 1) }, (_, i) => page(i + 2)));
  return { items: [first, ...rest].flatMap((p) => p.items), total: first.total };
}

export const crm = {
  auth: {
    login: async (input: LoginInput) => {
      const res = await request<LoginResponse>(contract("/auth/login"), post(input));
      setTokens(res);
      return res;
    },
    logout: async () => {
      const refreshToken = getRefreshToken();
      setTokens(null);
      if (refreshToken) await request<void>(contract("/auth/logout"), post({ refreshToken }));
    },
  },
  /** Public, no sign-in. */
  submitBooking: (body: unknown) => request<PublicLeadReceipt>(contract("/leads"), post(body)),
  leads: {
    list: (cityId: string | null, { signal }: Opts = {}) => everyPage<InboxLead>("/leads", cityId, signal),
    get: (leadId: string, { signal }: Opts = {}) => request<LeadDetail>(contract(`/leads/${id(leadId)}`), { signal }),
    reassign: (leadId: string, input: ReassignLeadInput) => request<LeadDetail>(contract(`/leads/${id(leadId)}/reassign`), post(input)),
    contact: (leadId: string, note?: string) => request<LeadDetail>(contract(`/leads/${id(leadId)}/contact`), post(note ? { note } : {})),
  },
  customers: {
    list: (cityId: string | null, { signal }: Opts = {}) => everyPage<Customer>("/customers", cityId, signal),
    get: (customerId: string, { signal }: Opts = {}) => request<CustomerDetail>(contract(`/customers/${id(customerId)}`), { signal }),
    timeline: (customerId: string, { signal }: Opts = {}) => request<Paged<TimelineItem>>(contract(`/customers/${id(customerId)}/timeline?pageSize=100`), { signal }),
    create: (input: CreateCustomerInput) => request<FindOrCreateCustomerResult>(contract("/customers"), post(input)),
    addNote: (customerId: string, body: string) => request<CustomerNote>(contract(`/customers/${id(customerId)}/notes`), post({ body })),
    merge: (input: MergeCustomersInput) => request<MergeCustomersResult>(contract("/customers/merge"), post(input)),
  },
};

/**
 * The real API has no endpoint for city, service or people names yet, so they are read off the
 * newest inquiries. Remove when GET /reference exists (requested from backend).
 */
export async function referenceFromLeads({ signal }: Opts = {}): Promise<Reference> {
  const { items } = await request<Paged<InboxLead>>(contract("/leads?pageSize=100"), { signal });
  const unique = (rows: Array<[string, string]>) => [...new Map(rows)].map(([rowId, name]) => ({ id: rowId, name }));
  return {
    cities: unique(items.map((l) => [l.cityId, l.cityName])),
    services: unique(items.map((l) => [l.serviceId, l.serviceName])),
    people: unique(items.flatMap((l) => (l.assigneeId && l.assigneeName ? [[l.assigneeId, l.assigneeName] as [string, string]] : []))),
  };
}
