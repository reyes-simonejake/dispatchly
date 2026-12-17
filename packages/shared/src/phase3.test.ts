import { describe, expect, it } from "vitest";
import {
  AcceptQuoteInput,
  CreateBookingInput,
  CreatePhotoInput,
  CreateQuoteInput,
  CrewJobDetail,
  CrewJobView,
  CrewSuggestionQuery,
  PHOTO_MAX_BYTES,
  PhotoKind,
  PhotoStatus,
  PublicQuote,
  ScheduleCheckKind,
  ScheduleCheckQuery,
  ScheduleConflictProblem,
  TimeOffKind,
  TimeOffStatus,
  computeQuoteMoney,
  discountReasonProblem,
  UpdateQuoteInput,
} from "./index.js";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const T0 = "2026-12-15T01:00:00.000Z";
const T1 = "2026-12-15T03:00:00.000Z";

describe("Phase 3 enums mirror the database", () => {
  it.each([
    [TimeOffKind, ["VACATION", "SICK", "PERSONAL", "OTHER"]],
    [TimeOffStatus, ["PENDING", "APPROVED", "REJECTED", "CANCELLED"]],
    [PhotoKind, ["BEFORE", "AFTER"]],
    [PhotoStatus, ["PENDING", "READY"]],
    [ScheduleCheckKind, ["DOUBLE_BOOKED", "TIME_OFF", "OUTSIDE_HOURS"]],
  ] as const)("%#", (schema, values) => expect(schema.options).toEqual(values));
});

describe("computeQuoteMoney (lines + 12% VAT - discount, deposit)", () => {
  it("adds VAT on the discounted subtotal and splits the deposit", () => {
    const m = computeQuoteMoney({ lines: [{ qty: 2, unitPriceMinor: 150_000 }, { qty: 1, unitPriceMinor: 50_000 }], discountMinor: 50_000 });
    expect(m.subtotalMinor).toBe(350_000);
    expect(m.taxMinor).toBe(36_000); // 12% of 300_000
    expect(m.totalMinor).toBe(350_000 + 36_000 - 50_000);
    expect(m.depositMinor).toBe(100_800); // 30% of 336_000
    expect(m.depositMinor + m.balanceMinor).toBe(m.totalMinor);
  });
  it("rounds half away from zero, in whole centavos", () => {
    // 12% of 1_042 = 125.04 -> 125 ; 12% of 1_046 = 125.52 -> 126 ; exactly .5: 12% of 1_041.67 not integral, use 4_167 bps case
    expect(computeQuoteMoney({ lines: [{ qty: 1, unitPriceMinor: 1_042 }] }).taxMinor).toBe(125);
    expect(computeQuoteMoney({ lines: [{ qty: 1, unitPriceMinor: 1_046 }] }).taxMinor).toBe(126);
    expect(computeQuoteMoney({ lines: [{ qty: 1, unitPriceMinor: 125 }], vatRateBps: 1000 }).taxMinor).toBe(13); // 12.5 -> 13
    expect(computeQuoteMoney({ lines: [{ qty: 1, unitPriceMinor: 5 }], depositBps: 5000 }).depositMinor).toBe(3); // 2.5 of 5.6 -> total 6, 3.0
  });
  it("deposit rounding never loses a centavo", () => {
    for (const unit of [1, 7, 99, 101, 12_345, 99_999]) {
      const m = computeQuoteMoney({ lines: [{ qty: 3, unitPriceMinor: unit }], depositBps: 3333 });
      expect(Number.isInteger(m.depositMinor) && Number.isInteger(m.balanceMinor)).toBe(true);
      expect(m.depositMinor + m.balanceMinor).toBe(m.totalMinor);
    }
  });
  it("zero total and zero deposit are fine", () => {
    const m = computeQuoteMoney({ lines: [{ qty: 1, unitPriceMinor: 0 }] });
    expect(m).toMatchObject({ totalMinor: 0, depositMinor: 0, balanceMinor: 0 });
  });
  it("refuses a discount above the subtotal and an overflowing total", () => {
    expect(() => computeQuoteMoney({ lines: [{ qty: 1, unitPriceMinor: 100 }], discountMinor: 101 })).toThrow(RangeError);
    expect(() => computeQuoteMoney({ lines: [{ qty: 999, unitPriceMinor: 2_000_000_000 }] })).toThrow(RangeError);
  });
  it("matches the DB CHECK: total = subtotal + tax - discount", () => {
    const m = computeQuoteMoney({ lines: [{ qty: 3, unitPriceMinor: 33_333 }], discountMinor: 777 });
    expect(m.totalMinor).toBe(m.subtotalMinor + m.taxMinor - m.discountMinor);
  });
});

describe("quote inputs", () => {
  it("a line is a price-list item OR a custom line, never a mix", () => {
    const base = { cityId: id(1), customerId: id(2) };
    expect(CreateQuoteInput.safeParse({ ...base, lines: [{ priceItemId: id(3), qty: 2 }] }).success).toBe(true);
    expect(CreateQuoteInput.safeParse({ ...base, lines: [{ description: "Oven", unitPriceMinor: 5_000, qty: 1 }] }).success).toBe(true);
    expect(CreateQuoteInput.safeParse({ ...base, lines: [{ priceItemId: id(3), unitPriceMinor: 1, qty: 1 }] }).success).toBe(false);
    expect(CreateQuoteInput.safeParse({ ...base, lines: [] }).success).toBe(false);
    expect(CreateQuoteInput.safeParse({ ...base, lines: [{ priceItemId: id(3), qty: 1 }], discountMinor: 1.5 }).success).toBe(false);
  });
  it("a discount reason is trimmed, 3 to 500 characters, and never holds a NUL", () => {
    const base = { cityId: id(1), customerId: id(2), lines: [{ priceItemId: id(3), qty: 1 }], discountMinor: 100 };
    expect(CreateQuoteInput.safeParse({ ...base, discountReason: "  Loyal customer  " }).data?.discountReason).toBe("Loyal customer");
    expect(CreateQuoteInput.safeParse({ ...base, discountReason: "ab" }).success).toBe(false);
    expect(CreateQuoteInput.safeParse({ ...base, discountReason: "   ab   " }).success).toBe(false);
    expect(CreateQuoteInput.safeParse({ ...base, discountReason: "x".repeat(500) }).success).toBe(true);
    expect(CreateQuoteInput.safeParse({ ...base, discountReason: "x".repeat(501) }).success).toBe(false);
    expect(CreateQuoteInput.safeParse({ ...base, discountReason: "Loyal\u0000customer" }).success).toBe(false);
    expect(CreateQuoteInput.safeParse({ ...base, addressId: "not-a-uuid" }).success).toBe(false);
    expect(CreateQuoteInput.safeParse({ ...base, addressId: id(4) }).success).toBe(true);
  });
  it("the discount and its reason go together", () => {
    expect(discountReasonProblem(0, undefined)).toBeNull();
    expect(discountReasonProblem(0, null)).toBeNull();
    expect(discountReasonProblem(100, "Loyal customer")).toBeNull();
    expect(discountReasonProblem(100, undefined)).toBe("discount_reason_required");
    expect(discountReasonProblem(100, "   ")).toBe("discount_reason_required");
    expect(discountReasonProblem(0, "Loyal customer")).toBe("discount_reason_without_discount");
  });
  it("a draft update sends at least one change and may clear the reason and address", () => {
    expect(UpdateQuoteInput.safeParse({}).success).toBe(false);
    expect(UpdateQuoteInput.safeParse({ discountReason: null, addressId: null }).success).toBe(true);
    expect(UpdateQuoteInput.safeParse({ discountMinor: 0 }).success).toBe(true);
    expect(UpdateQuoteInput.safeParse({ cityId: id(1) }).success).toBe(false);
    expect(UpdateQuoteInput.safeParse({ discountReason: "a\u0000bc" }).success).toBe(false);
  });
  it("acceptance needs a typed name", () => {
    expect(AcceptQuoteInput.safeParse({ name: "T" }).success).toBe(false);
    expect(AcceptQuoteInput.safeParse({ name: "  Teresa V.  " }).data?.name).toBe("Teresa V.");
  });
  it("the public quote carries no id, address or contact fields", () => {
    const keys = Object.keys(PublicQuote.shape);
    for (const forbidden of ["id", "cityId", "customerId", "leadId", "email", "phone", "address", "addressId", "discountReason", "publicToken", "acceptedByName"]) expect(keys).not.toContain(forbidden);
  });
});

describe("booking and schedule inputs", () => {
  const ok = { quoteId: id(1), addressId: id(2), startsAt: T0 };
  it("takes at most one of addressId or address (neither = the quote's own address)", () => {
    expect(CreateBookingInput.safeParse(ok).success).toBe(true);
    expect(CreateBookingInput.safeParse({ ...ok, addressId: undefined }).success).toBe(true);
    expect(CreateBookingInput.safeParse({ ...ok, address: { line1: "1 Mabini St", postcode: "6000" } }).success).toBe(false);
  });
  it("rejects an end before the start, over 12 hours, and a duplicated crew member", () => {
    expect(CreateBookingInput.safeParse({ ...ok, endsAt: T0 }).success).toBe(false);
    expect(CreateBookingInput.safeParse({ ...ok, endsAt: "2026-12-15T15:00:00.000Z" }).success).toBe(false);
    expect(CreateBookingInput.safeParse({ ...ok, crewUserIds: [id(5), id(5)] }).success).toBe(false);
  });
  it("an override reason is at least 5 characters", () => {
    expect(CreateBookingInput.safeParse({ ...ok, override: { reason: "ok" } }).success).toBe(false);
    expect(CreateBookingInput.safeParse({ ...ok, override: { reason: "Covering a sick day" } }).success).toBe(true);
  });
  it("schedule check takes a comma list of people", () => {
    const q = ScheduleCheckQuery.parse({ cityId: id(1), userIds: `${id(2)}, ${id(3)}`, startsAt: T0, endsAt: T1 });
    expect(q.userIds).toEqual([id(2), id(3)]);
    expect(ScheduleCheckQuery.safeParse({ cityId: id(1), userIds: "", startsAt: T0, endsAt: T1 }).success).toBe(false);
    expect(CrewSuggestionQuery.parse({ cityId: id(1), serviceId: id(2), startsAt: T0, endsAt: T1 }).limit).toBe(8);
  });
  it("the conflict problem is a 409 with code schedule_conflict", () => {
    const p = { title: "Conflict", status: 409, code: "schedule_conflict", overrideAllowed: true, conflicts: [{ userId: id(1), userName: "Sam", kind: "DOUBLE_BOOKED", refId: null, startsAt: T0, endsAt: T1 }] };
    expect(ScheduleConflictProblem.safeParse(p).success).toBe(true);
    expect(ScheduleConflictProblem.safeParse({ ...p, conflicts: [] }).success).toBe(false);
  });
});

describe("crew view never carries money or other crews", () => {
  const job = {
    id: id(1), reference: "JOB-000001", status: "SCHEDULED", serviceName: "Deep clean", scheduledStart: T0, scheduledEnd: T1,
    address: { line1: "1 Mabini St", line2: null, postcode: "6000", contactName: "Rosa", accessNotes: null, latitude: null, longitude: null },
    site: { visible: true, opensAt: T0, closesAt: null },
    startedAt: null, completedAt: null, onSiteMinutes: null, notes: null, cancelReason: null, checklistDone: 0, checklistTotal: 3, requiredRemaining: 3,
  };
  it("parses a clean job", () => expect(CrewJobView.safeParse(job).success).toBe(true));
  it("a hidden site is address null with site.visible false (SEC-32)", () => {
    expect(CrewJobView.safeParse({ ...job, address: null, site: { visible: false, opensAt: T0, closesAt: T1 } }).success).toBe(true);
    expect(CrewJobView.safeParse({ ...job, address: undefined }).success).toBe(false); // the key is always present
    expect(CrewJobView.safeParse({ ...job, site: { visible: true, opensAt: T0, closesAt: null, extra: 1 } }).success).toBe(false);
  });
  it.each(["priceMinor", "payoutMinor", "customerName", "assignees", "totalMinor", "quoteId"])("refuses %s", (field) => {
    expect(CrewJobView.safeParse({ ...job, [field]: 1 }).success).toBe(false);
    expect(CrewJobDetail.safeParse({ ...job, [field]: 1, checklist: [], photos: [], events: [] }).success).toBe(false);
  });
});

describe("photo input", () => {
  it("allows the four image types and up to 10 MiB", () => {
    expect(CreatePhotoInput.safeParse({ kind: "BEFORE", mimeType: "image/heic", sizeBytes: PHOTO_MAX_BYTES }).success).toBe(true);
    expect(CreatePhotoInput.safeParse({ kind: "BEFORE", mimeType: "image/svg+xml", sizeBytes: 10 }).success).toBe(false);
    expect(CreatePhotoInput.safeParse({ kind: "AFTER", mimeType: "image/png", sizeBytes: PHOTO_MAX_BYTES + 1 }).success).toBe(false);
    expect(CreatePhotoInput.safeParse({ kind: "AFTER", mimeType: "image/png", sizeBytes: 0 }).success).toBe(false);
  });
  it("never accepts a client storage key", () => {
    expect(CreatePhotoInput.safeParse({ kind: "AFTER", mimeType: "image/png", sizeBytes: 5, storageKey: "jobs/x" }).success).toBe(false);
  });
});

describe("NUL in free text (SEC-30)", () => {
  it("is refused in the typed name, decline reason, cancel and reopen reasons", async () => {
    const { DeclineQuoteInput, CancelJobInput, ReopenJobInput } = await import("./index.js");
    expect(AcceptQuoteInput.safeParse({ name: "Eve\u0000Mallory" }).success).toBe(false);
    expect(DeclineQuoteInput.safeParse({ reason: "no\u0000" }).success).toBe(false);
    expect(CancelJobInput.safeParse({ reason: "bad\u0000" }).success).toBe(false);
    expect(ReopenJobInput.safeParse({ reason: "missed\u0000room" }).success).toBe(false);
    expect(ReopenJobInput.safeParse({ reason: "Missed a room" }).success).toBe(true);
    expect(ReopenJobInput.safeParse({ reason: "Missed a room", override: { reason: "Crew is next door" } }).success).toBe(true);
    expect(ReopenJobInput.safeParse({ reason: "Missed a room", override: { reason: "no" } }).success).toBe(false);
    expect(ReopenJobInput.safeParse({}).success).toBe(false);
    expect(ReopenJobInput.safeParse({ reason: "Missed a room", override: { reason: "bad\u0000text" } }).success).toBe(false);
  });
});
