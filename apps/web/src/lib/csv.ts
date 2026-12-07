/**
 * One CSV cell: quoted, with spreadsheet formulas neutralised. A cell is a formula when its first
 * character, ignoring leading spaces, is = + - @ or a TAB or CR (some apps strip those before
 * evaluating). Such cells get a leading apostrophe.
 */
export function csvCell(v: string | number | null | undefined): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^\s*[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

/** Download rows as a CSV file. Values are quoted; formulas are neutralised. */
export function downloadCsv(filename: string, header: string[], rows: Array<Array<string | number | null | undefined>>) {
  const cell = csvCell;
  const body = [header, ...rows].map((r) => r.map(cell).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([`﻿${body}`], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
