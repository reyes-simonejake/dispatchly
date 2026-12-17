import { describe, expect, it } from "vitest";
import { maskPhone } from "../../src/messages/mask.js";
import { buildQuoteSentMessage, quoteMessageDedupeKey, QuoteMessageData } from "../../src/quotes/quote-message.js";

const base = { companyName: "Fixture Cleaning Co", totalMinor: 245_050, validUntil: new Date("2026-12-30T00:00:00Z"), email: "teresa@fixture.test", phone: "0917 222 0001" };

describe("buildQuoteSentMessage", () => {
  it("e-mails the customer with a masked address and no link", () => {
    const m = buildQuoteSentMessage(base);
    expect(m).toMatchObject({ channel: "EMAIL", status: "SENT", template: "quote.sent", failureReason: null });
    expect(m.recipientMasked).toBe("te***@fixture.test");
    expect(m.body).toContain("2,450.50");
    expect(m.body).toContain("2026-12-30");
    expect(m.body).not.toMatch(/https?:|\/quote\//i);
    expect(m.body).not.toMatch(/(password|passcode|token|secret|api[ _-]?key)\s*[=:]/i); // the messages_no_secret_shape CHECK
  });
  it("falls back to SMS (no subject) when there is no e-mail", () => {
    const m = buildQuoteSentMessage({ ...base, email: null });
    expect(m).toMatchObject({ channel: "SMS", status: "SENT", subject: null, recipientMasked: "*** *** 0001" });
  });
  it("logs a SKIPPED row with a reason when there is no way to reach the customer", () => {
    const m = buildQuoteSentMessage({ ...base, email: null, phone: "" });
    expect(m).toMatchObject({ status: "SKIPPED", recipientMasked: null });
    expect(m.failureReason).toMatch(/no e-mail or phone/);
  });
  it("copes with a quote that has no end date", () => {
    expect(buildQuoteSentMessage({ ...base, validUntil: null }).body).not.toContain("valid until");
  });
});

describe("maskPhone and keys", () => {
  it("keeps only the last four digits", () => {
    expect(maskPhone("+63 917 222 0001")).toBe("*** *** 0001");
    expect(maskPhone("12")).toBe("***");
  });
  it("one dedupe key per quote; job data is ids only", () => {
    expect(quoteMessageDedupeKey("q1")).toBe("quote-sent:q1");
    expect(QuoteMessageData.safeParse({ companyId: "x", quoteId: "y" }).success).toBe(false);
  });
});
