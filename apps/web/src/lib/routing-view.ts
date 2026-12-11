import type { LeadDetail, Role, RoutingDecision } from "@dispatchly/shared";

export const HANDED_TO_YOU = "Assigned to you by a manager";

/**
 * What a person may read about how an inquiry was routed. Managers see all of it. A cleaner only sees
 * decisions that gave the inquiry to them and were not made by hand: the manager's reason, and the
 * earlier owner's routing text, never show under the cleaner's own name.
 */
export function routingFor(role: Role, lead: Pick<LeadDetail, "assigneeId" | "routing">): RoutingDecision[] {
  if (role !== "STAFF") return lead.routing;
  return lead.routing.filter((d) => d.kind !== "MANUAL" && d.assigneeId !== null && d.assigneeId === lead.assigneeId);
}

/** The one line under "Looked after by". */
export function routingLine(role: Role, lead: Pick<LeadDetail, "assigneeId" | "routing" | "routingExplanation">): string {
  if (role !== "STAFF") return lead.routingExplanation ?? "No routing note was recorded.";
  return routingFor(role, lead).at(-1)?.explanation ?? HANDED_TO_YOU;
}
