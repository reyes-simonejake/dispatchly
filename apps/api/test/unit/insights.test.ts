import { describe, expect, it } from "vitest";
import { availableMinutes, merge, type Range } from "../../src/insights/availability.js";

const H = 3_600_000;
const monday = Date.parse("2026-06-01T00:00:00+08:00");
const t = (hour: number) => monday + hour * H;
const nineToFive = { mon: [["09:00", "17:00"] as [string, string]] };
const free = (extra: Range[] = [], off: Range[] = [], days = 1, hours: typeof nineToFive | null = nineToFive) => availableMinutes(hours, extra, off, monday, monday + days * 24 * H) / 60;

describe("hours someone could work", () => {
  it("joins ranges that overlap or touch", () => {
    expect(merge([[5, 6], [1, 3], [3, 4], [2, 3], [9, 9]])).toEqual([[1, 4], [5, 6]]);
  });
  it("counts each shift on its own weekday", () => {
    expect([free(), free([], [], 7), free([], [], 8)]).toEqual([8, 8, 16]);
  });
  it("adds an extra shift once, even where it overlaps the normal one, and only inside the period", () => {
    expect([free([[t(16), t(19)]]), free([[t(22), t(30)]])]).toEqual([10, 10]);
  });
  it("takes away time off only where there was work", () => {
    expect([free([], [[t(7), t(10)]]), free([], [[t(18), t(20)]]), free([], [[t(-48), t(72)]])]).toEqual([7, 8, 0]);
  });
  it("no schedule is 0, not always", () => {
    expect([free([], [], 7, null), free([[t(9), t(11)]], [], 1, null)]).toEqual([0, 2]);
  });
});
