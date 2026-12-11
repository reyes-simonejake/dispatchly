import { describe, expect, it } from "vitest";
import { bodyTypeAllowed } from "../../src/common/json-only.js";

describe("bodyTypeAllowed (SEC-25)", () => {
  it("allows JSON, bodiless posts and reads", () => {
    expect(bodyTypeAllowed("POST", "application/json; charset=utf-8", true)).toBe(true);
    expect(bodyTypeAllowed("PATCH", "application/merge-patch+json", true)).toBe(true);
    expect(bodyTypeAllowed("POST", undefined, false)).toBe(true);
    expect(bodyTypeAllowed("GET", "text/plain", false)).toBe(true);
  });
  it("refuses what a cross-site page can send without a preflight", () => {
    for (const type of ["application/x-www-form-urlencoded", "multipart/form-data; boundary=x", "text/plain", "application/jsonp"]) {
      expect(bodyTypeAllowed("POST", type, true)).toBe(false);
      expect(bodyTypeAllowed("POST", type, false)).toBe(false);
    }
    expect(bodyTypeAllowed("POST", undefined, true)).toBe(false);
  });
});
