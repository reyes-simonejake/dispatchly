import { describe, expect, it } from "vitest";
import { INTAKE_ECHO_TEXT, isIntakeEcho } from "../../src/leads/intake-echo.js";
import { clock } from "../../src/routing/engine.js";

describe("isIntakeEcho", () => {
  it("is true only for the automatic status line the form writes", () => {
    expect(isIntakeEcho({ kind: "STATUS", text: INTAKE_ECHO_TEXT, actor: null })).toBe(true);
    expect(isIntakeEcho({ kind: "STATUS", text: INTAKE_ECHO_TEXT, actor: { name: "Ana" } })).toBe(false); // a person typed it
    expect(isIntakeEcho({ kind: "NOTE", text: INTAKE_ECHO_TEXT, actor: null })).toBe(false);
    expect(isIntakeEcho({ kind: "STATUS", text: "Marked as contacted.", actor: null })).toBe(false);
  });
});

describe("clock", () => {
  const manila = "Asia/Manila";
  it("writes the day in full and the time in 12 hours, in the city's own time zone", () => {
    expect(clock(new Date("2026-12-12T00:00:00.000Z"), manila)).toBe("Saturday 8:00 AM");
    expect(clock(new Date("2026-12-13T05:30:00.000Z"), manila)).toBe("Sunday 1:30 PM");
  });
  it("handles midnight and noon", () => {
    expect(clock(new Date("2026-12-11T16:00:00.000Z"), manila)).toBe("Saturday 12:00 AM");
    expect(clock(new Date("2026-12-12T04:05:00.000Z"), manila)).toBe("Saturday 12:05 PM");
  });
});
