import { noteBodyFor } from "../../src/customers/customers.service.js";
import { MANAGER_ASSIGNED, staffRoutingExplanation } from "../../src/leads/lead-mapper.js";
import { describe, expect, it } from "vitest";
import { messageDedupeKey } from "../../src/messages/lead-notifications.js";
import { maskEmail } from "../../src/messages/mask.js";

describe("message log helpers", () => {
  it("masks an address so the full one is never stored", () => {
    expect(maskEmail("mia.manager@fixture.test")).toBe("mi***@fixture.test");
    expect(maskEmail("al@fixture.test")).toBe("a***@fixture.test");
    expect(maskEmail("not-an-address")).toBe("***");
  });

  it("builds one dedupe key per kind, lead, occasion and recipient", () => {
    expect(messageDedupeKey("SLA_BREACH_ALERT", "lead", 123, "u1")).toBe("sla-alert:lead:123:u1");
    expect(messageDedupeKey("LEAD_REASSIGNED", "lead", "dec", "u1")).toBe("lead-reassigned:lead:dec:u1");
  });
});

describe("SEC-17 pure rules", () => {
  it("shows staff the automatic explanation only when it gave them the lead", () => {
    expect(staffRoutingExplanation("me", { assigneeId: "me", explanation: "Assigned to Me: fewest leads." })).toBe("Assigned to Me: fewest leads.");
    expect(staffRoutingExplanation("me", { assigneeId: "them", explanation: "Assigned to Them." })).toBe(MANAGER_ASSIGNED);
    expect(staffRoutingExplanation("me", undefined)).toBe(MANAGER_ASSIGNED);
    expect(staffRoutingExplanation(null, undefined)).toBeNull();
  });
  it("cuts the merge reason for staff only, and leaves ordinary notes alone", () => {
    const note = 'Merged duplicate customer "A B". Reason: private words\nsecond line';
    expect(noteBodyFor("STAFF", note)).toBe('Merged duplicate customer "A B".');
    expect(noteBodyFor("CITY_MANAGER", note)).toBe(note);
    expect(noteBodyFor("STAFF", "Reason: bring a ladder")).toBe("Reason: bring a ladder");
  });
});
