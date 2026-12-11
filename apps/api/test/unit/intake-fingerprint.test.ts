import { describe, expect, it } from "vitest";
import { honeypotTripped, intakeFingerprint } from "../../src/intake/fingerprint.js";

const key = Buffer.from("k".repeat(32));

describe("intakeFingerprint", () => {
  it("is 64 hex characters, stable, and never contains the address", () => {
    const f = intakeFingerprint(key, "203.0.113.9");
    expect(f).toMatch(/^[0-9a-f]{64}$/);
    expect(f).toBe(intakeFingerprint(key, "203.0.113.9"));
    expect(f).not.toContain("203");
  });
  it("differs by address and by key, and nothing else the client sends (SEC-16)", () => {
    const base = intakeFingerprint(key, "203.0.113.9");
    expect(intakeFingerprint(key, "203.0.113.10")).not.toBe(base);
    expect(intakeFingerprint(Buffer.from("j".repeat(32)), "203.0.113.9")).not.toBe(base);
    expect(intakeFingerprint.length).toBe(2);
  });
  it("is the same for a whole IPv6 /64 and copes with a missing address", () => {
    expect(intakeFingerprint(key, "2001:db8::1")).toBe(intakeFingerprint(key, "2001:db8::ffff"));
    expect(intakeFingerprint(key, undefined)).toMatch(/^[0-9a-f]{64}$/);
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
