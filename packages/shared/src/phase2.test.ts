import { describe, expect, it } from "vitest";
import {
  AddCustomerNoteInput,
  AuthTokens,
  CreateCustomerInput,
  CustomerListQuery,
  InboxLead,
  LeadListQuery,
  LoginResponse,
  MergeCustomersInput,
  PublicLeadInput,
  PublicLeadReceipt,
  ReassignLeadInput,
  RefreshInput,
  RoutingDecision,
  RoutingDecisionKind,
  TimelineItem,
} from "./index.js";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const KEY = `wk_${"a".repeat(32)}`;
const base = { widgetKey: KEY, name: "Rhea Imperial", phone: "0917 123 4567", cityId: id(1), serviceId: id(2) };

describe("RoutingDecisionKind mirrors the database enum", () => {
  it("lists the five kinds in order", () => {
    expect(RoutingDecisionKind.options).toEqual(["INITIAL", "SLA_BREACH", "MANUAL", "CAPACITY", "ESCALATED"]);
  });
});

describe("PublicLeadInput", () => {
  it("accepts the minimum form and defaults attribution", () => {
    const r = PublicLeadInput.parse(base);
    expect(r.attribution).toEqual({});
    expect(r.email).toBeUndefined();
  });

  it("treats an empty email as missing and rejects a bad one", () => {
    expect(PublicLeadInput.parse({ ...base, email: "" }).email).toBeUndefined();
    expect(PublicLeadInput.safeParse({ ...base, email: "not-an-email" }).success).toBe(false);
  });

  it("captures utm, gclid and fbclid and trims them", () => {
    const r = PublicLeadInput.parse({ ...base, attribution: { gclid: "  abc ", utmCampaign: "Deep clean - Leeds", fbclid: "f1" } });
    expect(r.attribution).toMatchObject({ gclid: "abc", utmCampaign: "Deep clean - Leeds", fbclid: "f1" });
  });

  it("caps attribution and message sizes", () => {
    expect(PublicLeadInput.safeParse({ ...base, attribution: { gclid: "x".repeat(201) } }).success).toBe(false);
    expect(PublicLeadInput.safeParse({ ...base, attribution: { landingPage: "x".repeat(2001) } }).success).toBe(false);
    expect(PublicLeadInput.safeParse({ ...base, message: "x".repeat(2001) }).success).toBe(false);
    expect(PublicLeadInput.safeParse({ ...base, name: "x".repeat(121) }).success).toBe(false);
  });

  it("rejects a malformed widget key and non-uuid ids", () => {
    expect(PublicLeadInput.safeParse({ ...base, widgetKey: "wk_short" }).success).toBe(false);
    expect(PublicLeadInput.safeParse({ ...base, cityId: "leeds" }).success).toBe(false);
  });

  it("drops unknown keys (a client cannot choose the channel or the assignee)", () => {
    const r = PublicLeadInput.parse({ ...base, channel: "REFERRAL", assigneeId: id(9), status: "BOOKED" });
    expect(r).not.toHaveProperty("channel");
    expect(r).not.toHaveProperty("assigneeId");
    expect(r).not.toHaveProperty("status");
  });

  it("the receipt carries nothing but the status", () => {
    expect(PublicLeadReceipt.parse({ status: "received", leadId: id(1) })).toEqual({ status: "received" });
  });
});

describe("auth contract", () => {
  const tokens = {
    accessToken: "a".repeat(40),
    accessExpiresAt: "2026-12-07T09:30:00.000Z",
    refreshToken: "r".repeat(43),
    refreshExpiresAt: "2026-12-14T09:30:00.000Z",
  };
  it("accepts a token pair and rejects odd refresh tokens", () => {
    expect(AuthTokens.safeParse(tokens).success).toBe(true);
    expect(RefreshInput.safeParse({ refreshToken: "short" }).success).toBe(false);
    expect(RefreshInput.safeParse({ refreshToken: "a".repeat(40) + "!" }).success).toBe(false);
    expect(RefreshInput.safeParse({ refreshToken: "a".repeat(129) }).success).toBe(false);
  });
  it("login response embeds the session", () => {
    const session = {
      user: { id: id(1), companyId: id(2), name: "Mia Santos", email: "mia@example.test", role: "ADMIN", cityIds: [] },
      allCities: true,
      expiresAt: tokens.accessExpiresAt,
    };
    expect(LoginResponse.safeParse({ ...tokens, session }).success).toBe(true);
    expect(LoginResponse.safeParse(tokens).success).toBe(false);
  });
});

describe("LeadListQuery", () => {
  it("parses csv filters and defaults", () => {
    const q = LeadListQuery.parse({ status: "NEW,ASSIGNED", sla: "BREACHED", unassigned: "true" });
    expect(q.status).toEqual(["NEW", "ASSIGNED"]);
    expect(q.sla).toEqual(["BREACHED"]);
    expect(q.unassigned).toBe(true);
    expect(q.page).toBe(1);
    expect(q.pageSize).toBe(25);
    expect(q.sort).toBe("newest");
  });
  it("rejects an unknown status, an empty list and a huge page", () => {
    expect(LeadListQuery.safeParse({ status: "NEW,WON" }).success).toBe(false);
    expect(LeadListQuery.safeParse({ status: "," }).success).toBe(false);
    expect(LeadListQuery.safeParse({ page: 10_001 }).success).toBe(false);
    expect(LeadListQuery.safeParse({ pageSize: 101 }).success).toBe(false);
  });
  it("bounds the search text", () => {
    expect(LeadListQuery.safeParse({ q: "x".repeat(101) }).success).toBe(false);
  });
});

describe("reassign, customers and timeline", () => {
  it("a reassignment needs a reason", () => {
    expect(ReassignLeadInput.safeParse({ assigneeId: id(1), reason: "" }).success).toBe(false);
    expect(ReassignLeadInput.safeParse({ assigneeId: id(1), reason: "Customer asked for a named cleaner" }).success).toBe(true);
  });
  it("merge needs two different customers", () => {
    expect(MergeCustomersInput.safeParse({ survivorId: id(1), duplicateId: id(1) }).success).toBe(false);
    expect(MergeCustomersInput.safeParse({ survivorId: id(1), duplicateId: id(2), reason: "Same person" }).success).toBe(true);
  });
  it("customer create and note validate", () => {
    expect(CreateCustomerInput.safeParse({ name: "Ramil", phone: "0917 000 1111", cityId: id(1) }).success).toBe(true);
    expect(AddCustomerNoteInput.safeParse({ body: "   " }).success).toBe(false);
    expect(CustomerListQuery.parse({}).pageSize).toBe(25);
  });
  it("a timeline item points at a record", () => {
    const item = { id: "lead-1", kind: "LEAD_RECEIVED", at: "2026-12-07T09:30:00.000Z", title: "Lead received", text: null, by: null, ref: { type: "lead", id: id(1) } };
    expect(TimelineItem.safeParse(item).success).toBe(true);
    expect(TimelineItem.safeParse({ ...item, kind: "SMS" }).success).toBe(false);
  });
  it("InboxLead and RoutingDecision are strict about enums and times", () => {
    expect(RoutingDecision.safeParse({ kind: "NOPE" }).success).toBe(false);
    expect(InboxLead.safeParse({}).success).toBe(false);
  });
});
