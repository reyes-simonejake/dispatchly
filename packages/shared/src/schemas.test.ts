import { describe, expect, it } from "vitest";
import {
  AuditAction,
  Uuid,
  MessageChannel,
  MessageKind,
  MessageStatus,
  BookingStatus,
  CommissionKind,
  CompanySettingsInput,
  CreateLeadInput,
  CrewJob,
  CrewJobUpdateInput,
  InvoiceStatus,
  IsoDateTime,
  Job,
  JobStatus,
  LeadChannel,
  LeadStatus,
  MAX_PAGE,
  PageQuery,
  PayLineKind,
  PayStatus,
  PayType,
  PaymentMethod,
  PaymentStatus,
  PriceItemKind,
  ProblemDetails,
  QuoteStatus,
  Recurrence,
  Role,
  SessionRole,
  isInvoiceOverdue,
  paged,
  City,
} from "./index.js";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

describe("enums mirror prisma/schema.prisma exactly", () => {
  it.each([
    [Role, ["ADMIN", "CITY_MANAGER", "STAFF", "SUBCONTRACTOR"]],
    [LeadStatus, ["NEW", "ASSIGNED", "CONTACTED", "QUOTED", "BOOKED", "LOST"]],
    [JobStatus, ["SCHEDULED", "IN_PROGRESS", "DONE", "PAID", "CANCELLED"]],
    [LeadChannel, ["GOOGLE_ADS", "META_ADS", "ORGANIC", "REFERRAL", "DIRECT"]],
    [QuoteStatus, ["DRAFT", "SENT", "ACCEPTED", "DECLINED", "EXPIRED"]],
    [BookingStatus, ["PENDING", "CONFIRMED", "CANCELLED"]],
    [Recurrence, ["NONE", "WEEKLY", "FORTNIGHTLY", "MONTHLY"]],
    [InvoiceStatus, ["DRAFT", "SENT", "PART_PAID", "PAID", "VOID"]],
    [PaymentStatus, ["PENDING", "SUCCEEDED", "FAILED", "REFUNDED"]],
    [PaymentMethod, ["CARD", "BANK_TRANSFER", "CASH", "OTHER"]],
    [PayStatus, ["DRAFT", "APPROVED", "PAID"]],
    [PayLineKind, ["COMMISSION", "REFUND_DEDUCTION", "SUBCONTRACTOR_PAYOUT", "CORRECTION", "ADJUSTMENT", "BROUGHT_FORWARD"]],
    [PayType, ["HOURLY", "SALARY", "PER_JOB"]],
    [PriceItemKind, ["BASE", "EXTRA", "ADDON"]],
    [CommissionKind, ["PERCENT", "FLAT", "TIERED"]],
    [AuditAction, ["CREATE", "UPDATE", "DELETE", "LOGIN", "OVERRIDE"]],
    [MessageKind, ["LEAD_ASSIGNED", "LEAD_REASSIGNED", "SLA_BREACH_ALERT", "FIRST_RESPONSE", "QUOTE_SENT", "BOOKING_CONFIRMED", "JOB_REMINDER", "JOB_ASSIGNED", "JOB_COMPLETE", "INVOICE_SENT", "PAYMENT_REMINDER", "PAYMENT_RECEIVED", "REVIEW_REQUEST", "MANUAL"]],
    [MessageChannel, ["EMAIL", "SMS", "IN_APP"]],
    [MessageStatus, ["SENT", "DELIVERED", "FAILED", "SKIPPED"]],
  ] as const)("%#", (schema, values) => {
    expect(schema.options).toEqual(values);
  });

  it("keeps SYSTEM out of the client-facing Role", () => {
    expect(Role.safeParse("SYSTEM").success).toBe(false);
    expect(SessionRole.parse("SYSTEM")).toBe("SYSTEM");
  });
});

describe("IsoDateTime", () => {
  it("accepts UTC Z timestamps only", () => {
    expect(IsoDateTime.safeParse("2026-12-07T09:30:00.000Z").success).toBe(true);
    expect(IsoDateTime.safeParse("2026-12-07T17:30:00+08:00").success).toBe(false);
    expect(IsoDateTime.safeParse("2026-12-07").success).toBe(false);
  });
});

describe("CreateLeadInput", () => {
  const valid = {
    name: "Rosa Dimaculangan",
    phone: "+63 917 555 0142",
    cityId: id(1),
    serviceId: id(2),
    source: { channel: "GOOGLE_ADS", campaign: "deep-clean-cebu", gclid: "test-gclid", utmSource: "google" },
  };
  it("accepts a full ad lead and trims text", () => {
    const parsed = CreateLeadInput.parse({ ...valid, name: "  Rosa Dimaculangan  " });
    expect(parsed.name).toBe("Rosa Dimaculangan");
    expect(parsed.source.utmSource).toBe("google");
  });
  it("rejects non-uuid ids, bad phones, unknown channels and oversize fields", () => {
    expect(CreateLeadInput.safeParse({ ...valid, cityId: "cebu" }).success).toBe(false);
    expect(CreateLeadInput.safeParse({ ...valid, phone: "call me" }).success).toBe(false);
    expect(CreateLeadInput.safeParse({ ...valid, source: { channel: "TIKTOK" } }).success).toBe(false);
    expect(CreateLeadInput.safeParse({ ...valid, message: "x".repeat(2001) }).success).toBe(false);
  });
});

describe("Job vs CrewJob (SPEC §6 rule 6)", () => {
  const job = {
    id: id(3),
    reference: "JOB-000123",
    customerName: "Fictional Customer",
    address: "12 Sampaguita St",
    cityId: id(1),
    serviceId: id(2),
    status: "SCHEDULED",
    assigneeId: id(4),
    startsAt: "2026-12-08T01:00:00.000Z",
    endsAt: "2026-12-08T03:00:00.000Z",
    priceMinor: 245000,
  };
  it("internal Job may carry a price", () => {
    expect(Job.parse(job).priceMinor).toBe(245000);
  });
  it("CrewJob refuses an object that still carries a price", () => {
    expect(CrewJob.safeParse(job).success).toBe(false);
    const { priceMinor: _omit, ...crew } = job;
    expect(CrewJob.safeParse(crew).success).toBe(true);
  });
  it("subcontractor updates allow only status/startedAt/completedAt/notes", () => {
    expect(CrewJobUpdateInput.safeParse({ status: "DONE", notes: "All rooms done" }).success).toBe(true);
    expect(CrewJobUpdateInput.safeParse({ status: "PAID" }).success).toBe(false);
    expect(CrewJobUpdateInput.safeParse({ cityId: id(9) }).success).toBe(false);
  });
});

describe("CompanySettingsInput", () => {
  it("validates the SLA window", () => {
    const base = { companyName: "Kalinis Demo Co", defaultCityId: id(1) };
    expect(CompanySettingsInput.safeParse({ ...base, leadSlaMinutes: 15 }).success).toBe(true);
    expect(CompanySettingsInput.safeParse({ ...base, leadSlaMinutes: 0 }).success).toBe(false);
    expect(CompanySettingsInput.safeParse({ ...base, leadSlaMinutes: 241 }).success).toBe(false);
    expect(CompanySettingsInput.safeParse({ ...base, leadSlaMinutes: 1.5 }).success).toBe(false);
  });
});

describe("ProblemDetails", () => {
  it("requires status and title", () => {
    expect(ProblemDetails.parse({ status: 404, title: "Not Found" }).type).toBe("about:blank");
    expect(ProblemDetails.safeParse({ title: "x" }).success).toBe(false);
    expect(ProblemDetails.safeParse({ status: 200, title: "OK" }).success).toBe(false);
  });
});

describe("paging", () => {
  it("defaults and caps PageQuery", () => {
    expect(PageQuery.parse({})).toEqual({ page: 1, pageSize: 25 });
    expect(PageQuery.parse({ page: "2", pageSize: "50" })).toEqual({ page: 2, pageSize: 50 });
    expect(PageQuery.safeParse({ pageSize: 101 }).success).toBe(false);
  });
  it("bounds PageQuery.page (SEC-13)", () => {
    expect(PageQuery.parse({ page: String(MAX_PAGE) }).page).toBe(MAX_PAGE);
    for (const page of [MAX_PAGE + 1, "1e9", "99999999999999999999", 0, -1, 1.5, "abc"]) {
      expect(PageQuery.safeParse({ page }).success, String(page)).toBe(false);
    }
  });
  it("wraps items as { items, total }", () => {
    const Cities = paged(City);
    const city = { id: id(1), name: "Cebu", slug: "cebu", timezone: "Asia/Manila", active: true };
    expect(Cities.parse({ items: [city], total: 1 }).items).toHaveLength(1);
    expect(Cities.safeParse({ items: [city] }).success).toBe(false);
  });
});

describe("isInvoiceOverdue", () => {
  const now = new Date("2026-12-07T00:00:00Z");
  const base = { status: "SENT" as const, dueAt: "2026-12-01T00:00:00Z", totalMinor: 1000, paidMinor: 0 };
  it("is true for a sent, unpaid invoice past due", () => {
    expect(isInvoiceOverdue(base, now)).toBe(true);
    expect(isInvoiceOverdue({ ...base, status: "PART_PAID", paidMinor: 500 }, now)).toBe(true);
  });
  it("is false when paid, draft, void, not yet due or without a due date", () => {
    expect(isInvoiceOverdue({ ...base, paidMinor: 1000 }, now)).toBe(false);
    expect(isInvoiceOverdue({ ...base, status: "DRAFT" }, now)).toBe(false);
    expect(isInvoiceOverdue({ ...base, status: "VOID" }, now)).toBe(false);
    expect(isInvoiceOverdue({ ...base, dueAt: "2026-12-08T00:00:00Z" }, now)).toBe(false);
    expect(isInvoiceOverdue({ ...base, dueAt: null }, now)).toBe(false);
  });
});

describe("Uuid", () => {
  it("accepts any Postgres uuid, including ids derived from md5()", () => {
    expect(Uuid.safeParse("9e107d9d-372b-b682-6bd8-1d3542a419d6").success).toBe(true);
    expect(Uuid.safeParse("not-a-uuid").success).toBe(false);
  });
});
