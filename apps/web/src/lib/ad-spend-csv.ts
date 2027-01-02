/**
 * Reads an ad-cost file in the browser: comma or semicolon, quoted fields, a byte-order mark, peso amounts turned into
 * centavos on the digits (never floating point), and days written YYYY-MM-DD. Every problem is reported against its line
 * before anything is sent.
 */
import { AD_SPEND_IMPORT_MAX_ROWS, AdSpendRow } from "@dispatchly/shared";
import { hasMisplacedComma, isTooLargePesos, parsePesos } from "./money-input";

/** A file longer than this is not a month of ad costs; split it. */
export const AD_FILE_MAX_ROWS = 5000;
export const AD_FILE_MAX_BYTES = 1_000_000;

export interface Delimited {
  rows: Array<{ line: number; cells: string[] }>;
  /** The line a quote opened on and was never closed, which means the rows after it were swallowed. */
  openQuoteLine: number | null;
}

/** Lines of cells. Quoted cells may hold the delimiter, line breaks and doubled quotes. `line` is where each row starts. */
export function parseDelimited(text: string): Delimited {
  const src = text.replace(/^﻿/, "");
  const head = src.slice(0, src.search(/[\r\n]/) >>> 0);
  const delimiter = head.split(";").length > head.split(",").length ? ";" : ",";
  const rows: Array<{ line: number; cells: string[] }> = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  let quoteLine = 0;
  let line = 1;
  let start = 1;
  const endRow = () => {
    cells.push(cell);
    if (cells.some((c) => c.trim() !== "")) rows.push({ line: start, cells });
    cells = [];
    cell = "";
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i] as string;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else {
        cell += ch;
        if (ch === "\n") line++;
      }
    } else if (ch === '"' && cell.trim() === "") {
      cell = "";
      quoted = true;
      quoteLine = line;
    } else if (ch === delimiter) {
      cells.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      endRow();
      line++;
      start = line;
    } else cell += ch;
  }
  endRow();
  return { rows, openQuoteLine: quoted ? quoteLine : null };
}

export interface FileRow {
  /** Line in the file, as a spreadsheet numbers it. */
  line: number;
  campaign: string;
  day: string;
  cost: string;
  /** Set when the row can be sent. */
  row: AdSpendRow | null;
  errors: string[];
}

export type ParsedFile = { ok: true; rows: FileRow[] } | { ok: false; problem: string };

const COLUMNS = ["campaign", "day", "cost", "impressions", "clicks"] as const;
const COUNT = /^(\d+|[1-9]\d{0,2}(?:,\d{3})+)$/;

const realDay = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(`${day}T00:00:00Z`)) && new Date(`${day}T00:00:00Z`).toISOString().startsWith(day);

function costProblem(text: string): string {
  if (text === "") return "The cost is empty.";
  if (isTooLargePesos(text)) return "That cost is too large.";
  if (hasMisplacedComma(text)) return "Use a dot for centavos, like 1250.50.";
  return "Write the cost as pesos, like 1250.50.";
}

export function readAdSpendFile(text: string): ParsedFile {
  const parsedText = parseDelimited(text);
  if (parsedText.openQuoteLine !== null) return { ok: false, problem: `A quote opened on line ${parsedText.openQuoteLine} is never closed. Fix it and choose the file again.` };
  const [head, ...body] = parsedText.rows;
  if (!head) return { ok: false, problem: "This file is empty." };
  const names = head.cells.map((c) => c.trim().toLowerCase());
  // A spreadsheet may leave empty cells at the end of the first line; they are not columns.
  while (names.at(-1) === "") names.pop();
  const at = Object.fromEntries(COLUMNS.map((c) => [c, names.indexOf(c)])) as Record<(typeof COLUMNS)[number], number>;
  const missing = (["campaign", "day", "cost"] as const).filter((c) => at[c] < 0);
  if (missing.length) return { ok: false, problem: `The first line must name the columns. Missing: ${missing.join(", ")}.` };
  // A column we don't read could swallow the second half of "1,250.50" and leave a cost of 1.
  const extra = names.find((n) => !(COLUMNS as readonly string[]).includes(n));
  if (extra !== undefined) return { ok: false, problem: `We don’t read a column called “${extra}”. Keep only campaign, day, cost, impressions and clicks.` };
  if (new Set(names).size !== names.length) return { ok: false, problem: "The first line names the same column twice." };
  if (body.length === 0) return { ok: false, problem: "The file has column names but no rows." };
  if (body.length > AD_FILE_MAX_ROWS) return { ok: false, problem: `The file has ${body.length} rows. Send at most ${AD_FILE_MAX_ROWS} at a time.` };

  const seen = new Map<string, number>();
  const rows = body.map(({ line, cells }): FileRow => {
    const value = (c: (typeof COLUMNS)[number]) => (at[c] < 0 ? "" : (cells[at[c]] ?? "").trim());
    const campaign = value("campaign");
    const day = value("day");
    const cost = value("cost");
    const errors: string[] = [];
    if (cells.slice(names.length).some((c) => c.trim() !== "")) errors.push("This row has too many columns. Put quotes around amounts with a comma.");
    else if (cells.length < names.length) errors.push("This row has too few columns. Keep the commas for empty ones.");
    if (cells.some((c) => /[\r\n]/.test(c.trim()))) errors.push("This row has a line break inside quotes. Check the quotes.");
    if (!campaign) errors.push("The campaign name is empty.");
    else if (campaign.length > 100) errors.push("The campaign name is longer than 100 letters.");
    if (!realDay(day)) errors.push("Write the day as YYYY-MM-DD, like 2026-12-05.");
    else if (day < "2000-01-01" || day > "2100-12-31") errors.push("Pick a day between 2000 and 2100.");
    const amountMinor = parsePesos(cost);
    if (amountMinor === null) errors.push(costProblem(cost));
    const count = (c: "impressions" | "clicks") => {
      const raw = value(c);
      if (!raw) return 0;
      const n = COUNT.test(raw) ? Number(raw.replaceAll(",", "")) : NaN;
      if (Number.isNaN(n) || n > 2_147_483_647) errors.push(`${c === "clicks" ? "Clicks" : "Impressions"} must be a whole number.`);
      return n;
    };
    const impressions = count("impressions");
    const clicks = count("clicks");

    let row: AdSpendRow | null = null;
    if (errors.length === 0) {
      const parsed = AdSpendRow.safeParse({ campaign, day, amountMinor, impressions, clicks });
      if (parsed.success) row = parsed.data;
      else errors.push(parsed.error.issues[0]?.message ?? "Check this row.");
    }
    if (row) {
      const key = `${row.day} ${row.campaign}`;
      const first = seen.get(key);
      if (first !== undefined) {
        errors.push(`This campaign and day is already on line ${first}.`);
        row = null;
      } else seen.set(key, line);
    }
    return { line, campaign, day, cost, row, errors };
  });
  return { ok: true, rows };
}

/** Under the API's 32 KB body limit, with room to spare. */
export const AD_PART_MAX_BYTES = 28_000;

/**
 * The parts a file is sent in: each at most what the API takes in one request, counted both in rows and in the UTF-8 bytes
 * of the body (long names with accents reach the byte limit first). `sent` picks what of a row goes in the body.
 */
export function inParts<T>(rows: readonly T[], sent: (row: T) => unknown = (row) => row): T[][] {
  const encoder = new TextEncoder();
  const size = (value: unknown) => encoder.encode(JSON.stringify(value)).length;
  const empty = size({ rows: [] });
  const parts: T[][] = [];
  let part: T[] = [];
  let bytes = empty;
  for (const row of rows) {
    // The comma between rows counts too.
    const add = size(sent(row)) + (part.length ? 1 : 0);
    if (part.length && (part.length === AD_SPEND_IMPORT_MAX_ROWS || bytes + add > AD_PART_MAX_BYTES)) {
      parts.push(part);
      part = [];
      bytes = empty + size(sent(row));
    } else bytes += add;
    part.push(row);
  }
  if (part.length) parts.push(part);
  return parts;
}
