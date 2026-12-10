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
