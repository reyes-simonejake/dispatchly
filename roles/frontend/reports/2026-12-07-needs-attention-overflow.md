# Needs attention: text overlapping the next column

Cause: `IdCell` was `whitespace-nowrap` with no truncation, so a long reference such as `LD-LIVE-1796634312807` (made by the live mock) spilled 63px into the "What to do" column. The meta line under the title was `truncate` (one line, no tooltip).

Fix, in the shared cells (`apps/web/src/components/data-table/cells.tsx`):
- `IdCell` now uses `Truncate` (one line, ellipsis, tooltip only when clipped).
- `TextCell` second line clamps to 2 lines (`line-clamp-2 break-words`) with the full text in `title`.
Status, date, money and number cells were already one-line nowrap and are untouched. Short values look the same in every table.

Proof: throwaway Playwright script, long ref and long meta injected into row 1, widths 1024/1280/1440/1920/2560/375. Before: FAIL at all six (spill 63px). After: OK at all six, no cell content outside its cell, `scrollWidth <= innerWidth`. At 375 the table scrolls inside its card only.
typecheck, lint (0 errors), test (11 passed), build pass. e2e: 78 passed, 10 skipped, same as main without the change (not 80).
