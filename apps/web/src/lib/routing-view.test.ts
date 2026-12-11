import type { RoutingDecision } from "@dispatchly/shared";
import { describe, expect, it } from "vitest";
import { HANDED_TO_YOU, routingFor, routingLine } from "./routing-view";

const d = (over: Partial<RoutingDecision>): RoutingDecision => ({
  id: "d",
  kind: "INITIAL",
  at: "2026-12-12T01:00:00.000Z",
  ruleVersion: 1,
  rule: "round-robin",
  explanation: "Assigned to Ana in 0s: least busy.",
  assigneeId: "ana",
  assigneeName: "Ana",
  previousAssigneeId: null,
  previousAssigneeName: null,
  actorName: null,
  reason: null,
  decidedInMs: 0,
  candidates: [],
  ...over,
});

const handedOver = { assigneeId: "bea", routingExplanation: "Assigned to Ana in 0s: least busy.", routing: [d({}), d({ id: "m", kind: "MANUAL", assigneeId: "bea", explanation: "Moved by Mo. Reason: Ana is away", actorName: "Mo", reason: "Ana is away" })] };

describe("routingLine", () => {
  it("shows a neutral line to a cleaner who was handed the inquiry", () => {
    expect(routingLine("STAFF", handedOver)).toBe(HANDED_TO_YOU);
    expect(routingFor("STAFF", handedOver)).toEqual([]);
  });
  it("never shows a manager's reason to a cleaner", () => {
    const text = JSON.stringify(routingFor("STAFF", handedOver));
    expect(text).not.toContain("away");
  });
  it("keeps the router's own sentence when it picked the cleaner", () => {
    const own = { assigneeId: "ana", routingExplanation: "x", routing: [d({})] };
    expect(routingLine("STAFF", own)).toBe("Assigned to Ana in 0s: least busy.");
  });
  it("shows managers everything", () => {
    expect(routingLine("CITY_MANAGER", handedOver)).toBe(handedOver.routingExplanation);
    expect(routingFor("CITY_MANAGER", handedOver)).toHaveLength(2);
  });
});
