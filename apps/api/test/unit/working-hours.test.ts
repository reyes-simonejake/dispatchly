import { describe, expect, it } from "vitest";
import { isOnShift, localParts, nextShiftStart, parseWorkingHours, zonedToUtc } from "../../src/routing/working-hours.js";

const MANILA = "Asia/Manila"; // UTC+8, no DST
const split = { mon: [["08:00", "12:00"], ["13:00", "17:00"]], tue: [["08:00", "12:00"], ["13:00", "17:00"]], wed: [["08:00", "17:00"]], fri: [["08:00", "17:00"]] };
const hours = parseWorkingHours(split)!;

describe("parseWorkingHours", () => {
  it("accepts the db contract and rejects anything else as null", () => {
    expect(hours).not.toBeNull();
    expect(parseWorkingHours(null)).toBeNull();
    expect(parseWorkingHours({ mon: [["8:00", "12:00"]] })).toBeNull();
    expect(parseWorkingHours({ monday: [["08:00", "12:00"]] })).toBeNull();
    expect(parseWorkingHours("08:00-17:00")).toBeNull();
  });
});

describe("localParts and zonedToUtc", () => {
  it("reads wall-clock time in the city zone", () => {
    // 2026-12-09 is a Wednesday. 02:00Z = 10:00 in Manila.
    expect(localParts(new Date("2026-12-09T02:00:00Z"), MANILA)).toMatchObject({ year: 2026, month: 12, day: 9, weekday: "wed", minutes: 600 });
    // 17:00Z is already Thursday 01:00 in Manila
    expect(localParts(new Date("2026-12-09T17:00:00Z"), MANILA)).toMatchObject({ day: 10, weekday: "thu", minutes: 60 });
  });
  it("converts wall-clock back to UTC, including a DST zone", () => {
    expect(zonedToUtc(2026, 12, 10, 480, MANILA).toISOString()).toBe("2026-12-10T00:00:00.000Z");
    expect(zonedToUtc(2026, 7, 1, 540, "Europe/London").toISOString()).toBe("2026-07-01T08:00:00.000Z"); // BST
    expect(zonedToUtc(2026, 12, 1, 540, "Europe/London").toISOString()).toBe("2026-12-01T09:00:00.000Z"); // GMT
  });
});

describe("isOnShift", () => {
  it("is true inside an interval, false in the lunch gap and after hours; end is exclusive", () => {
    expect(isOnShift(hours, MANILA, new Date("2026-12-07T01:00:00Z"))).toBe(true); // Mon 09:00
    expect(isOnShift(hours, MANILA, new Date("2026-12-07T04:30:00Z"))).toBe(false); // Mon 12:30 lunch
    expect(isOnShift(hours, MANILA, new Date("2026-12-07T09:00:00Z"))).toBe(false); // Mon 17:00 exactly
    expect(isOnShift(hours, MANILA, new Date("2026-12-07T08:59:00Z"))).toBe(true); // Mon 16:59
    expect(isOnShift(hours, MANILA, new Date("2026-12-12T02:00:00Z"))).toBe(false); // Sat: not listed
  });
  it("null hours means no schedule (available); an empty schedule means never", () => {
    expect(isOnShift(null, MANILA, new Date("2026-12-12T02:00:00Z"))).toBe(true);
    expect(isOnShift({}, MANILA, new Date("2026-12-09T02:00:00Z"))).toBe(false);
  });
});

describe("nextShiftStart", () => {
  it("returns the same instant when already on shift", () => {
    const t = new Date("2026-12-07T01:00:00Z");
    expect(nextShiftStart(hours, MANILA, t)).toEqual(t);
  });
  it("finds the end of lunch, the next morning and the next working day", () => {
    expect(nextShiftStart(hours, MANILA, new Date("2026-12-07T04:30:00Z"))!.toISOString()).toBe("2026-12-07T05:00:00.000Z"); // Mon 13:00
    expect(nextShiftStart(hours, MANILA, new Date("2026-12-07T10:00:00Z"))!.toISOString()).toBe("2026-12-08T00:00:00.000Z"); // Mon 18:00 -> Tue 08:00
    expect(nextShiftStart(hours, MANILA, new Date("2026-12-10T10:00:00Z"))!.toISOString()).toBe("2026-12-11T00:00:00.000Z"); // Thu night (Thu off) -> Fri 08:00
    expect(nextShiftStart(hours, MANILA, new Date("2026-12-12T02:00:00Z"))!.toISOString()).toBe("2026-12-14T00:00:00.000Z"); // Sat -> Mon
  });
  it("returns null for someone who never works, and the time itself for no schedule", () => {
    const t = new Date("2026-12-09T02:00:00Z");
    expect(nextShiftStart({}, MANILA, t)).toBeNull();
    expect(nextShiftStart(null, MANILA, t)).toEqual(t);
  });
});
