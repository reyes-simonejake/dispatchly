import { describe, expect, it } from "vitest";
import { honeypotTripped, intakeFingerprint } from "../../src/intake/fingerprint.js";

const key = Buffer.from("k".repeat(32));

describe("intakeFingerprint", () => {
  it("is 64 hex characters, stable, and never contains the address", () => {
    const f = intakeFingerprint(key, "203.0.113.9", "Mozilla/5.0");
    expect(f).toMatch(/^[0-9a-f]{64}$/);
    expect(f).toBe(intakeFingerprint(key, "203.0.113.9", "Mozilla/5.0"));
    expect(f).not.toContain("203");
  });
  it("differs by address, by agent and by key", () => {
    const base = intakeFingerprint(key, "203.0.113.9", "UA");
    expect(intakeFingerprint(key, "203.0.113.10", "UA")).not.toBe(base);
    expect(intakeFingerprint(key, "203.0.113.9", "UB")).not.toBe(base);
    expect(intakeFingerprint(Buffer.from("j".repeat(32)), "203.0.113.9", "UA")).not.toBe(base);
  });
  it("copes with missing values and bounds hostile header sizes", () => {
    expect(intakeFingerprint(key, undefined, undefined)).toMatch(/^[0-9a-f]{64}$/);
    const huge = "x".repeat(1_000_000);
    expect(intakeFingerprint(key, "1.1.1.1", huge)).toBe(intakeFingerprint(key, "1.1.1.1", huge.slice(0, 300)));
  });
  it("does not let ip and agent run together (a|bc vs ab|c)", () => {
    expect(intakeFingerprint(key, "a", "bc")).not.toBe(intakeFingerprint(key, "ab", "c"));
  });
});

describe("honeypotTripped", () => {
  it("only trips on real text", () => {
    expect(honeypotTripped(undefined)).toBe(false);
    expect(honeypotTripped("")).toBe(false);
    expect(honeypotTripped("   ")).toBe(false);
    expect(honeypotTripped("http://spam.example")).toBe(true);
  });
});
