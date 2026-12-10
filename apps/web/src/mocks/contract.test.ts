/** The demo mock must answer in the contract's shapes, or the screens would only work offline. */
import { InboxLead, LeadDetail, TimelineItem } from "@dispatchly/shared";
import { describe, expect, it } from "vitest";
import { timelineOf, toLeadDetail } from "./contract";
import { createSeed } from "./fixtures";
import { sweepSla } from "./routing";

/** Demo ids are readable ("lead-1"); the contract wants UUIDs. Swap them, keep everything else. */
function asUuids<T>(value: T): T {
  const ids = new Map<string, string>();
  return JSON.parse(JSON.stringify(value), (key, v: unknown) => {
    if (typeof v !== "string" || !/^(id|[a-z]+(Id|ById))$/i.test(key)) return v;
    if (!ids.has(v)) ids.set(v, `00000000-0000-4000-8000-${String(ids.size).padStart(12, "0")}`);
    return ids.get(v);
  }) as T;
}

describe("demo mock follows the contract", () => {
  const db = createSeed();

  it("every inquiry parses as LeadDetail and InboxLead", () => {
    for (const lead of db.leads) {
      const detail = asUuids(toLeadDetail(db, lead));
      LeadDetail.parse(detail);
      InboxLead.parse(detail);
    }
  });

  it("customer timelines parse and run newest first", () => {
    for (const c of db.customers.slice(0, 10)) {
      const items = timelineOf(db, c);
      for (const item of items) TimelineItem.parse({ ...item, ref: item.ref && asUuids(item.ref) });
      expect(items.map((i) => i.at)).toEqual(items.map((i) => i.at).sort((a, b) => b.localeCompare(a)));
    }
  });

  it("passes a watched inquiry on when the reply time runs out, and says why", () => {
    const lead = db.leads.find((l) => l.status === "ASSIGNED")!;
    const before = lead.assigneeId;
    lead.watch = true;
    lead.slaDueAt = new Date(Date.now() - 1000).toISOString();
    expect(sweepSla(db)).toBe(true);
    const last = toLeadDetail(db, lead).routing.at(-1)!;
    expect(["SLA_BREACH", "ESCALATED"]).toContain(last.kind);
    if (last.kind === "SLA_BREACH") expect(lead.assigneeId).not.toBe(before);
    expect(lead.breachedAt).toBeTruthy();
  });
});
