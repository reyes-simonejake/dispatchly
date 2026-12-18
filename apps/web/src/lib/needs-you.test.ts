import { describe, expect, it } from "vitest";
import type { Invoice, Lead } from "@/api/types";
import { buildNeedsYou } from "./needs-you";

const NOW = Date.parse("2026-12-11T04:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

const lead = (id: string, slaDueAt: string, extra: Partial<Lead> = {}) =>
  ({ id, customerName: id, serviceId: "s", cityId: "c", assigneeId: "p", status: "NEW", createdAt: ago(5000), slaDueAt, ...extra }) as Lead;
const invoice = (id: string, dueAt: string) => ({ id, number: id, customerName: id, cityId: "c", totalMinor: 100_00, status: "SENT", isOverdue: true, dueAt, lastReminderAt: null }) as Invoice;
const lk = { city: () => "San Isidoro", service: () => "Office clean", person: (id: string | null) => (id ? "Kiko Abad" : null) };

describe("buildNeedsYou", () => {
  it("puts the longest wait first, then late payments oldest first, then unassigned", () => {
    const items = buildNeedsYou(
      [lead("short-wait", ago(4)), lead("unowned", ago(-10), { assigneeId: null }), lead("long-wait", ago(61)), lead("not-yet-late", ago(-10))],
      [invoice("late-2d", ago(2 * 1440)), invoice("late-45d", ago(45 * 1440))],
      NOW,
      lk,
    );
    expect(items.map((i) => i.id)).toEqual(["long-wait", "short-wait", "late-45d", "late-2d", "unowned"]);
    expect(items.map((i) => i.action)).toEqual(["Reply", "Reply", "Open", "Open", "Assign"]);
  });

  it("says what each one wants or owes, and where it stands", () => {
    const items = buildNeedsYou([lead("a", ago(4), { assigneeId: null }), lead("c", ago(-10), { assigneeId: null })], [invoice("b", ago(1440))], NOW, lk);
    expect(items.map((i) => [i.what, i.state])).toEqual([
      ["Office clean", "no one on it yet"],
      ["₱100.00", "not reminded yet"],
      ["Office clean", "reply not due yet"],
    ]);
  });
});
