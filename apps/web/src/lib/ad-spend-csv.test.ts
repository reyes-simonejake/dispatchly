import { AD_SPEND_IMPORT_MAX_ROWS } from "@dispatchly/shared";
import { describe, expect, it } from "vitest";
import { AD_PART_MAX_BYTES, inParts, parseDelimited, readAdSpendFile } from "./ad-spend-csv";
import { conversionFile } from "./conversion-csv";
import { periodFrom, reportToday } from "./insight-period";

const read = (text: string) => {
  const file = readAdSpendFile(text);
  if (!file.ok) throw new Error(file.problem);
  return file.rows;
};

describe("ad cost file", () => {
  it("reads a byte order mark, quotes, semicolons and Windows line ends", () => {
    const rows = read('\uFEFFCampaign;Day;Cost;Clicks\r\n"spring; ""deep""";2026-12-05;"₱1,250.50";1,024\r\n\r\n');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.row).toEqual({ campaign: 'spring; "deep"', day: "2026-12-05", amountMinor: 125_050, impressions: 0, clicks: 1024 });
  });

  it("keeps line numbers across a quoted line break", () => {
    expect(parseDelimited('a,b\n"x\ny",1\nz,2').rows.map((r) => r.line)).toEqual([1, 2, 4]);
  });

  it("turns pesos into centavos without float error", () => {
    const rows = read("campaign,day,cost\na,2026-12-05,0.29\nb,2026-12-05,1234567.07");
    expect(rows.map((r) => r.row?.amountMinor)).toEqual([29, 123_456_707]);
  });

  it("says what is wrong with each row", () => {
    const rows = read('campaign,day,cost\n,2026-12-05,10\na,05/12/2026,10\na,2026-02-30,10\na,2026-12-05,"12,50"\na,2026-12-05,-4\nb,2026-12-05,1\nb,2026-12-05,2');
    expect(rows.map((r) => r.row !== null)).toEqual([false, false, false, false, false, true, false]);
    expect(rows[1]!.errors[0]).toMatch(/YYYY-MM-DD/);
    expect(rows[3]!.errors[0]).toMatch(/dot for centavos/);
    expect(rows[6]!.errors[0]).toMatch(/already on line 7/);
  });

  it("refuses a file without the columns, or without rows", () => {
    for (const text of ["", "campaign,cost\na,1", "campaign,day,cost\n"]) expect(readAdSpendFile(text).ok).toBe(false);
  });

  const TOO_MANY = "This row has too many columns. Put quotes around amounts with a comma.";

  it("never imports the first half of an amount split by its comma", () => {
    const [row] = read("campaign,day,cost\na,2026-01-01,1,250.50");
    expect([row!.row, row!.errors]).toEqual([null, [TOO_MANY]]);
  });

  it("catches the split when the header ends in empty cells", () => {
    const [row] = read("campaign,day,cost,,\na,2026-01-01,1,250.50");
    expect([row!.row, row!.errors]).toEqual([null, [TOO_MANY]]);
  });

  it("catches a split that runs through the optional columns", () => {
    const header = "campaign,day,cost,impressions,clicks\n";
    expect(read(`${header}a,2026-01-01,1,250,900,12`)[0]).toMatchObject({ row: null, errors: [TOO_MANY] });
    for (const line of ["a,2026-01-01,1,250.50", "a,2026-01-01,1,250"]) expect(read(header + line)[0]!.row).toBeNull();
    expect(read(`${header}a,2026-01-01,1,250.50`)[0]!.errors).toContain("Impressions must be a whole number.");
    expect(read(`${header}a,2026-01-01,1,250.50,`)[0]!.row).toBeNull();
    expect(read(`${header}a,2026-01-01,10,,`)[0]!.row).toMatchObject({ amountMinor: 1000, impressions: 0, clicks: 0 });
  });

  it("refuses a column it does not read, which could hide the rest of an amount", () => {
    const file = readAdSpendFile("campaign,day,cost,note\na,2026-01-01,1,250.50");
    expect(file).toMatchObject({ ok: false, problem: expect.stringContaining("note") });
  });

  it("refuses a file that ends inside a quote instead of losing the rows after it", () => {
    const file = readAdSpendFile('campaign,day,cost\na,2026-01-01,10\n"b,2026-01-02,10\nc,2026-01-03,10');
    expect(file).toMatchObject({ ok: false, problem: expect.stringContaining("line 3") });
  });

  it("does not pass rows that two stray quotes have glued together", () => {
    const [row] = read('campaign,day,cost\n"a,2026-01-01,10\nb",2026-01-02,10');
    expect(row!.row).toBeNull();
    expect(row!.errors.join()).toMatch(/line break/);
  });

  it("keeps each part under the body limit, measured in UTF-8 bytes", () => {
    const rows = Array.from({ length: 400 }, (_, i) => ({ campaign: `${"ñ".repeat(96)}${i}`, day: "2026-12-05", amountMinor: 2_000_000_000, impressions: 1, clicks: 1 }));
    const parts = inParts(rows);
    expect(parts.flat()).toEqual(rows);
    expect(parts.length).toBeGreaterThan(Math.ceil(400 / AD_SPEND_IMPORT_MAX_ROWS));
    for (const part of parts) {
      expect(new TextEncoder().encode(JSON.stringify({ rows: part })).length).toBeLessThanOrEqual(AD_PART_MAX_BYTES);
      expect(part.length).toBeLessThanOrEqual(AD_SPEND_IMPORT_MAX_ROWS);
    }
  });

  it("sends in parts the API accepts, losing nothing", () => {
    const parts = inParts(Array.from({ length: AD_SPEND_IMPORT_MAX_ROWS * 2 + 1 }, (_, i) => i));
    expect(parts.map((p) => p.length)).toEqual([AD_SPEND_IMPORT_MAX_ROWS, AD_SPEND_IMPORT_MAX_ROWS, 1]);
    expect(parts.flat().at(-1)).toBe(AD_SPEND_IMPORT_MAX_ROWS * 2);
  });
});

describe("conversion file", () => {
  const row = { clickId: "abc", convertedAt: "2026-12-05T17:30:00.000Z", valueMinor: 345_005, currency: "PHP" as const, jobReference: "J-1" };

  it("writes Philippine time and pesos with two decimals for Google", () => {
    expect(conversionFile("GOOGLE_ADS", [row]).rows[0]).toEqual(["abc", "Job completed", "2026-12-06 01:30:00+0800", "3450.05", "PHP"]);
  });

  it("writes a click value and seconds for Meta", () => {
    const at = Date.parse(row.convertedAt);
    expect(conversionFile("META_ADS", [row]).rows[0]).toEqual(["Purchase", String(at / 1000), `fb.1.${at}.abc`, "3450.05", "PHP", "J-1"]);
  });
});

describe("report period", () => {
  // 20:00 UTC on 4 Dec is already 5 Dec in the Philippines.
  const now = Date.parse("2026-12-04T20:00:00Z");

  it("counts days in Philippine time", () => {
    expect(reportToday(now)).toBe("2026-12-05");
    expect(periodFrom(new URLSearchParams("range=7d"), now)).toMatchObject({ from: "2026-11-29", to: "2026-12-05" });
    expect(periodFrom(new URLSearchParams("range=month"), now)).toMatchObject({ from: "2026-12-01", to: "2026-12-05" });
  });

  it("falls back to 30 days on half-typed or backwards dates", () => {
    for (const q of ["range=custom&from=2026-12-05", "range=custom&from=2026-12-05&to=2026-12-01", "range=nonsense"]) {
      expect(periodFrom(new URLSearchParams(q), now).range).toBe("30d");
    }
  });
});
