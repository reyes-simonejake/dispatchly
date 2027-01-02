/** Reads a CSV file the app downloaded: quoted cells, doubled quotes, CRLF, a byte-order mark. Rows are keyed by the first line's names. */
export function parseCsv(text: string): { header: string[]; rows: Record<string, string>[] } {
  const lines: string[][] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (src[i + 1] === '"') cell += src[++i];
      else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      cells.push(cell);
      cell = "";
    } else if (ch === "\n") {
      lines.push([...cells, cell]);
      cells = [];
      cell = "";
    } else if (ch !== "\r") cell += ch;
  }
  if (cell || cells.length) lines.push([...cells, cell]);
  const [header = [], ...body] = lines;
  return { header, rows: body.map((row) => Object.fromEntries(header.map((name, i) => [name, row[i] ?? ""]))) };
}
