import { describe, expect, it } from "vitest";
import { captureAttribution } from "./attribution";
import { possibleDuplicates } from "./duplicates";

function memory(): Storage {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k), clear: () => m.clear(), key: () => null, length: 0 };
}

describe("first-touch attribution", () => {
  const ad = "?utm_source=google&utm_medium=cpc&utm_campaign=Deep+clean&gclid=abc&fbclid=def";

  it("captures campaign parameters, landing page and referrer from the landing URL", () => {
    expect(captureAttribution(ad, `https://x.test/book${ad}`, "https://www.google.com/", memory())).toEqual({
      utmSource: "google",
      utmMedium: "cpc",
      utmCampaign: "Deep clean",
      gclid: "abc",
      fbclid: "def",
      landingPage: `https://x.test/book${ad}`,
      referrer: "https://www.google.com/",
    });
  });

  it("keeps the first ad visit, and lets an ad replace a visit that had no campaign", () => {
    const store = memory();
    captureAttribution("", "https://x.test/book", "", store);
    expect(captureAttribution(ad, "", "", store).gclid).toBe("abc");
    expect(captureAttribution("?gclid=later", "", "", store).gclid).toBe("abc");
    expect(captureAttribution("", "", "", store).gclid).toBe("abc");
  });
});

describe("possible duplicates", () => {
  const c = (id: string, phone: string, email: string | null) => ({ id, name: id, phone, email, cityId: "c", jobsCount: 0, lifetimeValueMinor: 0, lastJobAt: null, createdAt: "2026-01-01T00:00:00Z" });
  it("matches phone numbers written differently and emails by case, and ignores blanks", () => {
    const found = possibleDuplicates([c("a", "+63 917 123 4567", null), c("b", "0917-123-4567", "x@y.test"), c("d", "", "X@y.test"), c("e", "", null)]);
    expect(found.get("a")).toEqual(["b"]);
    expect(found.get("b")?.sort()).toEqual(["a", "d"]);
    expect(found.has("e")).toBe(false);
  });
});
