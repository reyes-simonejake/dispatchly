import { describe, expect, it } from "vitest";
import { findNulPath } from "../../src/common/validation.js";
import { PUBLIC_TOKEN_SHAPE } from "../../src/quotes/quotes.service.js";

describe("findNulPath (SEC-30)", () => {
  it("finds a NUL in nested values and keys, and ignores clean input", () => {
    expect(findNulPath({ a: { b: ["ok", "x\u0000"] } })).toBe("a.b.1");
    expect(findNulPath({ "k\u0000": 1 })).toBe("(key)");
    expect(findNulPath({ a: "fine", n: 3, z: null })).toBeNull();
  });
});

describe("PUBLIC_TOKEN_SHAPE", () => {
  it("accepts uuid-like and url-safe tokens, rejects NUL, short, long and odd characters", () => {
    expect(PUBLIC_TOKEN_SHAPE.test("0d000000-0000-4000-8000-000000000004")).toBe(true);
    for (const bad of ["short", `${"a".repeat(30)}\u0000`, "a".repeat(101), `${"a".repeat(30)}/..`, ""]) expect(PUBLIC_TOKEN_SHAPE.test(bad)).toBe(false);
  });
});
