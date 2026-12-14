/**
 * Pure (SEC-17). Which lead events a STAFF member may see. An ASSIGNED line names the previous owner, other
 * people's capacity or a manager's reason, so STAFF see only the ones tied to them: one they wrote themselves, or
 * the automatic line that is the explanation of a routing decision that gave THEM the lead. Everything else about
 * who owned the lead before is left out (the routing panel already says "Assigned to you by a manager").
 */
export function staffMaySeeEvent(e: { kind: string; text: string; actorId: string | null }, userId: string, ownAutomaticExplanations: ReadonlySet<string>): boolean {
  if (e.kind !== "ASSIGNED") return true;
  if (e.actorId === userId) return true;
  return e.actorId === null && ownAutomaticExplanations.has(e.text);
}
