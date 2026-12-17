/**
 * Phase 3 contract endpoints (packages/shared): quotes, booking, scheduling, jobs, the crew app and photos.
 * The same paths and shapes are served by the real API and by the demo mock (mocks/phase3.ts).
 */
import type {
  AcceptQuoteInput,
  AssignCrewInput,
  BookingResult,
  CancelJobInput,
  ReopenJobInput,
  CreateBookingInput,
  CreateQuoteInput,
  CustomerAddress,
  PriceListItem,
  ReassignJobInput,
  SendQuoteInput,
  CreatePhotoInput,
  CrewJobDetail,
  CrewJobView,
  CrewSuggestion,
  DeclineQuoteInput,
  JobDetail,
  JobNotesInput,
  JobPhoto,
  JobSummary,
  JobTransitionInput,
  Paged,
  PhotoDownloadUrl,
  PhotoUploadTicket,
  PublicQuote,
  Quote,
  RescheduleJobInput,
  ScheduleCheckResult,
  TickChecklistInput,
} from "@dispatchly/shared";
import { ApiError, apiUrl, contract, request } from "./client";
import type { Job } from "./types";

type Opts = { signal?: AbortSignal };
const id = encodeURIComponent;
const post = (body: unknown = {}): RequestInit => ({ method: "POST", body: JSON.stringify(body) });
const qs = (params: Record<string, string | number | null | undefined>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : "";
};

/** The calendar and board work on one row per job with one lead: the first lead, else the first person. */
export function toJob(s: JobSummary): Job {
  const lead = s.assignees.find((a) => a.isLead) ?? s.assignees[0];
  return {
    id: s.id,
    reference: s.reference,
    customerName: s.customerName,
    address: s.addressLine,
    cityId: s.cityId,
    serviceId: s.serviceId,
    status: s.status,
    assigneeId: lead?.userId ?? "",
    startsAt: s.scheduledStart,
    endsAt: s.scheduledEnd,
    ...(s.priceMinor === null ? {} : { priceMinor: s.priceMinor }),
    assignees: s.assignees,
    checklistDone: s.checklistDone,
    checklistTotal: s.checklistTotal,
  };
}

/** Lists are small per window; read every page (100 a page) up to a cap. */
const JOB_CAP = 500;
async function everyJobPage(params: Record<string, string | null>, signal?: AbortSignal): Promise<JobSummary[]> {
  const page = (n: number) => request<Paged<JobSummary>>(contract(`/jobs${qs({ ...params, page: n, pageSize: 100 })}`), { signal });
  const first = await page(1);
  const pages = Math.ceil(Math.min(first.total, JOB_CAP) / 100);
  const rest = await Promise.all(Array.from({ length: Math.max(0, pages - 1) }, (_, i) => page(i + 2)));
  return [first, ...rest].flatMap((p) => p.items);
}

export const p3 = {
  quotes: {
    list: (params: { status?: string; cityId?: string | null; customerId?: string }, { signal }: Opts = {}) =>
      request<Paged<Quote>>(contract(`/quotes${qs({ status: params.status, cityId: params.cityId, customerId: params.customerId, pageSize: 100 })}`), { signal }),
    create: (input: CreateQuoteInput) => request<Quote>(contract("/quotes"), post(input)),
    send: (quoteId: string, input: SendQuoteInput) => request<Quote>(contract(`/quotes/${id(quoteId)}/send`), post(input)),
  },
  /** The price list (managers and cleaners on the office team; a partner team is refused). Prices are before VAT. */
  priceItems: {
    list: (q: { cityId: string; serviceId: string }, { signal }: Opts = {}) => request<PriceListItem[]>(contract(`/price-items${qs(q)}`), { signal }),
  },
  addresses: {
    list: (customerId: string, { signal }: Opts = {}) => request<CustomerAddress[]>(contract(`/customers/${id(customerId)}/addresses`), { signal }),
  },
  publicQuote: {
    get: (token: string, { signal }: Opts = {}) => request<PublicQuote>(contract(`/public/quotes/${id(token)}`), { signal }),
    accept: (token: string, input: AcceptQuoteInput) => request<PublicQuote>(contract(`/public/quotes/${id(token)}/accept`), post(input)),
    decline: (token: string, input: DeclineQuoteInput) => request<PublicQuote>(contract(`/public/quotes/${id(token)}/decline`), post(input)),
  },
  booking: {
    create: (input: CreateBookingInput) => request<BookingResult>(contract("/bookings"), post(input)),
  },
  schedule: {
    check: (q: { cityId: string; userIds: string[]; startsAt: string; endsAt: string; excludeJobId?: string }, { signal }: Opts = {}) =>
      request<ScheduleCheckResult>(contract(`/schedule/check${qs({ ...q, userIds: q.userIds.join(",") })}`), { signal }),
    suggestions: (q: { cityId: string; serviceId: string; startsAt: string; endsAt: string; excludeJobId?: string }, { signal }: Opts = {}) =>
      request<CrewSuggestion[]>(contract(`/schedule/crew-suggestions${qs({ ...q, limit: 8 })}`), { signal }),
  },
  jobs: {
    list: async (cityId: string | null, range?: { from: string; to: string }, { signal }: Opts = {}) =>
      (await everyJobPage({ cityId, from: range?.from ?? null, to: range?.to ?? null }, signal)).map(toJob),
    get: (jobId: string, { signal }: Opts = {}) => request<JobDetail>(contract(`/jobs/${id(jobId)}`), { signal }),
    reschedule: (jobId: string, input: RescheduleJobInput) => request<JobDetail>(contract(`/jobs/${id(jobId)}/reschedule`), post(input)),
    assign: (jobId: string, input: AssignCrewInput) => request<JobDetail>(contract(`/jobs/${id(jobId)}/assignments`), post(input)),
    reassign: (jobId: string, input: ReassignJobInput) => request<JobDetail>(contract(`/jobs/${id(jobId)}/reassign`), post(input)),
    unassign: (jobId: string, userId: string) => request<JobDetail>(contract(`/jobs/${id(jobId)}/assignments/${id(userId)}`), { method: "DELETE" }),
    transition: (jobId: string, input: JobTransitionInput) => request<JobDetail>(contract(`/jobs/${id(jobId)}/transition`), post(input)),
    cancel: (jobId: string, input: CancelJobInput) => request<JobDetail>(contract(`/jobs/${id(jobId)}/cancel`), post(input)),
    reopen: (jobId: string, input: ReopenJobInput) => request<JobDetail>(contract(`/jobs/${id(jobId)}/reopen`), post(input)),
  },
  crew: {
    today: ({ signal }: Opts = {}) => request<CrewJobView[]>(contract("/crew/jobs/today"), { signal }),
    range: (range: { from: string; to: string }, { signal }: Opts = {}) => request<CrewJobView[]>(contract(`/crew/jobs${qs(range)}`), { signal }),
    get: (jobId: string, { signal }: Opts = {}) => request<CrewJobDetail>(contract(`/crew/jobs/${id(jobId)}`), { signal }),
    start: (jobId: string) => request<CrewJobDetail>(contract(`/crew/jobs/${id(jobId)}/start`), post()),
    finish: (jobId: string) => request<CrewJobDetail>(contract(`/crew/jobs/${id(jobId)}/finish`), post()),
    tick: (jobId: string, itemId: string, input: TickChecklistInput) =>
      request<CrewJobDetail>(contract(`/crew/jobs/${id(jobId)}/checklist/${id(itemId)}`), { method: "PATCH", body: JSON.stringify(input) }),
    notes: (jobId: string, input: JobNotesInput) => request<CrewJobDetail>(contract(`/crew/jobs/${id(jobId)}/notes`), { method: "PUT", body: JSON.stringify(input) }),
  },
  photos: {
    announce: (jobId: string, input: CreatePhotoInput) => request<PhotoUploadTicket>(contract(`/jobs/${id(jobId)}/photos`), post(input)),
    confirm: (jobId: string, photoId: string) => request<JobPhoto>(contract(`/jobs/${id(jobId)}/photos/${id(photoId)}/confirm`), post()),
    url: (jobId: string, photoId: string, { signal }: Opts = {}) => request<PhotoDownloadUrl>(contract(`/jobs/${id(jobId)}/photos/${id(photoId)}/url`), { signal }),
    /**
     * Step 2 of the upload: PUT the raw bytes to the address the server built, with exactly the headers it named.
     * No sign-in header goes along (the address is the permission), and the file never touches our API.
     */
    upload: async (ticket: PhotoUploadTicket["upload"], file: Blob): Promise<void> => {
      let response: Response;
      try {
        response = await fetch(apiUrl(ticket.url), { method: "PUT", headers: ticket.headers, body: file });
      } catch {
        throw new ApiError(0, "The photo didn’t upload. Check your internet connection and try again.");
      }
      if (!response.ok) throw new ApiError(response.status, response.status === 403 ? "The upload link ran out. Try the photo again." : "The photo didn’t upload. Try it again.");
    },
  },
};
