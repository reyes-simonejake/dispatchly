import { describe, expect, it } from "vitest";
import { ApiError } from "@/api/client";
import { toJob } from "@/api/phase3";
import { checklistProgress, finishBlockedMessage, judgeMove, openRequired } from "./job-rules";
import { checkPhoto, formatBytes, mimeOf } from "./photo-rules";
import { quoteView } from "./quote-view";
import { conflictFrom, describeConflict, groupByPerson } from "./schedule-conflict";

const conflict = { userId: "u1", userName: "Maria Santos", kind: "DOUBLE_BOOKED" as const, refId: null, startsAt: "2026-12-15T01:00:00.000Z", endsAt: "2026-12-15T03:30:00.000Z" };

describe("judgeMove (one step at a time)", () => {
  it("allows the next step only", () => {
    expect(judgeMove("SCHEDULED", "IN_PROGRESS", true)).toEqual({ ok: true, kind: "forward", to: "IN_PROGRESS" });
    expect(judgeMove("IN_PROGRESS", "DONE", false)).toEqual({ ok: true, kind: "forward", to: "DONE" });
    expect(judgeMove("SCHEDULED", "DONE", true)).toMatchObject({ ok: false });
  });
  it("lets only a manager reopen, and never drags to Paid or Cancelled", () => {
    expect(judgeMove("DONE", "IN_PROGRESS", true)).toMatchObject({ ok: true, kind: "reopen" });
    expect(judgeMove("DONE", "IN_PROGRESS", false)).toMatchObject({ ok: false });
    expect(judgeMove("DONE", "PAID", true)).toMatchObject({ ok: false });
    expect(judgeMove("SCHEDULED", "CANCELLED", true)).toMatchObject({ ok: false });
    expect(judgeMove("PAID", "DONE", true)).toMatchObject({ ok: false });
  });
});

describe("checklist gate", () => {
  const items = [
    { id: "a", label: "Kitchen", required: true, done: true },
    { id: "b", label: "Bathroom", required: true, done: false },
    { id: "c", label: "Windows", required: false, done: false },
  ];
  it("counts only required items that are open", () => {
    expect(openRequired(items).map((i) => i.id)).toEqual(["b"]);
    expect(checklistProgress(items)).toEqual({ done: 1, total: 3 });
  });
  it("words the block", () => {
    expect(finishBlockedMessage(0)).toBeNull();
    expect(finishBlockedMessage(1)).toMatch(/1 required step left/);
    expect(finishBlockedMessage(3)).toMatch(/3 required steps left/);
  });
});

describe("photo rules", () => {
  it("accepts allowed types under the limit", () => {
    expect(checkPhoto({ name: "a.jpg", type: "image/jpeg", size: 2_000_000 }, 0)).toEqual({ ok: true, mimeType: "image/jpeg" });
    expect(checkPhoto({ name: "IMG_1.HEIC", type: "", size: 900_000 }, 3)).toEqual({ ok: true, mimeType: "image/heic" });
  });
  it("refuses wrong type, empty, too big and a full job", () => {
    expect(checkPhoto({ name: "a.gif", type: "image/gif", size: 10 }, 0)).toMatchObject({ ok: false });
    expect(checkPhoto({ name: "a.png", type: "image/png", size: 0 }, 0)).toMatchObject({ ok: false });
    expect(checkPhoto({ name: "a.png", type: "image/png", size: 10_485_761 }, 0)).toMatchObject({ ok: false });
    expect(checkPhoto({ name: "a.png", type: "image/png", size: 10 }, 40)).toMatchObject({ ok: false });
  });
  it("formats sizes", () => {
    expect(formatBytes(2_097_152)).toBe("2.0 MB");
    expect(mimeOf({ name: "x.webp", type: "" })).toBe("image/webp");
  });
});

describe("quoteView", () => {
  const base = { status: "SENT" as const, canRespond: true, validUntil: "2099-01-01T00:00:00.000Z" };
  it("maps statuses to what the customer sees", () => {
    expect(quoteView(base)).toBe("open");
    expect(quoteView({ ...base, status: "ACCEPTED", canRespond: false })).toBe("accepted");
    expect(quoteView({ ...base, status: "DECLINED", canRespond: false })).toBe("declined");
    expect(quoteView({ ...base, status: "EXPIRED", canRespond: false })).toBe("expired");
    expect(quoteView({ ...base, status: "DRAFT", canRespond: false })).toBe("withdrawn");
  });
  it("treats a SENT quote past its date as expired at once", () => {
    expect(quoteView({ ...base, validUntil: "2020-01-01T00:00:00.000Z" })).toBe("expired");
    expect(quoteView({ ...base, canRespond: false })).toBe("expired");
  });
});

describe("schedule conflicts", () => {
  it("reads conflicts and overrideAllowed off a 409 schedule_conflict", () => {
    const err = new ApiError(409, "busy", "schedule_conflict", [], undefined, { conflicts: [conflict], overrideAllowed: true });
    expect(conflictFrom(err)).toEqual({ conflicts: [conflict], overrideAllowed: true });
    expect(conflictFrom(new ApiError(409, "busy", "schedule_conflict", [], undefined, { conflicts: [conflict] }))?.overrideAllowed).toBe(false);
  });
  it("ignores every other error", () => {
    expect(conflictFrom(new ApiError(409, "x", "job_closed"))).toBeNull();
    expect(conflictFrom(new ApiError(500, "x"))).toBeNull();
    expect(conflictFrom(new Error("x"))).toBeNull();
  });
  it("describes and groups", () => {
    expect(describeConflict(conflict)).toMatch(/^Maria Santos already has a job, /);
    expect(groupByPerson([conflict, { ...conflict, kind: "TIME_OFF" }, { ...conflict, userId: "u2", userName: "Ben" }]).map((g) => [g.userName, g.items.length])).toEqual([["Maria Santos", 2], ["Ben", 1]]);
  });
});

describe("toJob", () => {
  it("keeps the lead as the row and carries the checklist count", () => {
    const job = toJob({
      id: "j", reference: "JB-1", status: "SCHEDULED", cityId: "c", serviceId: "s", serviceName: "Deep clean", customerId: "cu", customerName: "Ana", addressLine: "1 Rizal St",
      scheduledStart: "2026-12-15T01:00:00.000Z", scheduledEnd: "2026-12-15T03:00:00.000Z",
      assignees: [{ userId: "b", name: "B", kind: "STAFF", isLead: false }, { userId: "a", name: "A", kind: "STAFF", isLead: true }],
      priceMinor: null, checklistDone: 1, checklistTotal: 4,
    });
    expect(job.assigneeId).toBe("a");
    expect(job.priceMinor).toBeUndefined();
    expect(job.checklistTotal).toBe(4);
  });
});
