import { describe, expect, it } from "vitest";
import { type CrewCandidate, explainCandidate, rankCrew, toSuggestions } from "../../src/scheduling/crew-ranking.js";
import { toCandidate } from "../../src/scheduling/scheduling.service.js";

const c = (over: Partial<CrewCandidate> & { userId: string }): CrewCandidate => ({
  name: over.userId, role: "STAFF", isFree: true, conflicts: [], distanceKm: null, rating: null, ratingCount: 0, jobsThatDay: 0, ...over,
});

describe("rankCrew: free, nearest, best rated, fewest jobs that day", () => {
  it("free people come before busy ones, however near or well rated the busy ones are", () => {
    const out = rankCrew([c({ userId: "busy", isFree: false, conflicts: ["DOUBLE_BOOKED"], distanceKm: 0.1, rating: 5 }), c({ userId: "free", distanceKm: 30, rating: 3 })]);
    expect(out.map((x) => x.userId)).toEqual(["free", "busy"]);
  });
  it("then nearest first; people with no distance go after those with one", () => {
    const out = rankCrew([c({ userId: "none" }), c({ userId: "far", distanceKm: 9 }), c({ userId: "near", distanceKm: 1.2 })]);
    expect(out.map((x) => x.userId)).toEqual(["near", "far", "none"]);
  });
  it("then best rated, unrated last", () => {
    const out = rankCrew([c({ userId: "unrated", distanceKm: 2 }), c({ userId: "ok", distanceKm: 2, rating: 4.1 }), c({ userId: "best", distanceKm: 2, rating: 4.9 })]);
    expect(out.map((x) => x.userId)).toEqual(["best", "ok", "unrated"]);
  });
  it("then fewest jobs that day, then name, then id: a total order", () => {
    const out = rankCrew([c({ userId: "3", name: "Bea", jobsThatDay: 1 }), c({ userId: "2", name: "Ana", jobsThatDay: 1 }), c({ userId: "1", name: "Ana", jobsThatDay: 1 }), c({ userId: "0", name: "Zed", jobsThatDay: 0 })]);
    expect(out.map((x) => x.userId)).toEqual(["0", "1", "2", "3"]);
  });
  it("does not change its input and is stable between calls", () => {
    const input = [c({ userId: "b", name: "B" }), c({ userId: "a", name: "A" })];
    const before = JSON.stringify(input);
    expect(rankCrew(input).map((x) => x.userId)).toEqual(rankCrew([...input].reverse()).map((x) => x.userId));
    expect(JSON.stringify(input)).toBe(before);
  });
});

describe("explanations", () => {
  it("says why someone is free, near, rated and how loaded", () => {
    const text = explainCandidate(c({ userId: "x", distanceKm: 2.449, rating: 4.8, ratingCount: 31, jobsThatDay: 1 }));
    expect(text).toBe("Free at that time. 2.4 km from the nearest job before or after. Rated 4.8 (31 reviews). 1 other job that day.");
  });
  it("says why someone is not free, and handles no data", () => {
    const text = explainCandidate(c({ userId: "x", isFree: false, conflicts: ["DOUBLE_BOOKED", "TIME_OFF"] }));
    expect(text).toContain("Not free: already has another job or travel time then, has approved time off.");
    expect(text).toContain("No job nearby to compare distance.");
    expect(text).toContain("Not rated yet.");
    expect(text).toContain("No other job that day.");
  });
  it("never mentions pay, phone or e-mail", () => {
    expect(explainCandidate(c({ userId: "x", rating: 5, ratingCount: 1 }))).not.toMatch(/pay|phone|mail|rate:/i);
  });
});

describe("toSuggestions", () => {
  it("numbers from 1, cuts at the limit and rounds the distance", () => {
    const out = toSuggestions([c({ userId: "a", distanceKm: 3.14159 }), c({ userId: "b", distanceKm: 1 }), c({ userId: "d", distanceKm: 5 })], 2);
    expect(out.map((s) => [s.rank, s.userId])).toEqual([[1, "b"], [2, "a"]]);
    expect(out[1]?.distanceKm).toBe(3.14);
    expect(out[0]).not.toHaveProperty("role");
    expect(out[0]?.kind).toBe("STAFF");
  });
  it("reads database rows (numeric as Decimal, bigint-safe counts)", () => {
    const cand = toCandidate({ userId: "u", name: "N", role: "SUBCONTRACTOR", isFree: true, conflicts: null, distanceKm: 2, rating: { toString: () => "4.50" }, ratingCount: 3, jobsThatDay: 0 });
    expect(cand).toMatchObject({ rating: 4.5, conflicts: [], ratingCount: 3 });
  });
});
