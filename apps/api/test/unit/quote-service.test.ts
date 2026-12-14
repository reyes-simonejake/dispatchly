import { describe, expect, it } from "vitest";
import { serviceIdOfLines } from "../../src/quotes/quote-policy.js";
import { ReassignJobInput } from "@dispatchly/shared";

const items = new Map([
  ["a", { id: "a", serviceId: "svc-regular", kind: "ADDON" }],
  ["b", { id: "b", serviceId: "svc-deep", kind: "BASE" }],
]);

describe("serviceIdOfLines", () => {
  it("prefers the BASE line's service, else the first price-list line, else null", () => {
    expect(serviceIdOfLines([{ priceItemId: "a" }, { priceItemId: "b" }], items)).toBe("svc-deep");
    expect(serviceIdOfLines([{ priceItemId: "a" }], items)).toBe("svc-regular");
    expect(serviceIdOfLines([{ priceItemId: null }, { priceItemId: "gone" }], items)).toBeNull();
    expect(serviceIdOfLines([], items)).toBeNull();
  });
});

describe("ReassignJobInput", () => {
  const u1 = "0fab0000-0000-4000-8000-000000000001";
  const u2 = "0fab0000-0000-4000-8000-000000000002";
  it("needs two different people, and refuses unknown fields", () => {
    expect(ReassignJobInput.safeParse({ fromUserId: u1, toUserId: u2 }).success).toBe(true);
    expect(ReassignJobInput.safeParse({ fromUserId: u1, toUserId: u1 }).success).toBe(false);
    expect(ReassignJobInput.safeParse({ fromUserId: u1, toUserId: u2, isLead: true }).success).toBe(false);
  });
});
