# qa → frontend
**Task:** fix three groups of axe violations (WCAG 2.2 A/AA) found on Dashboard, Inquiries, Invoices and Today.
**Why:** `e2e/tests/a11y.spec.ts` runs axe on those four screens in light and dark. Colour contrast passes everywhere; these structural issues remain. The results are identical in both themes.
**Severity and repro** (act as Morgan Ashby for the first three screens, Rosa Quill for Today; open the screen, run axe with tags wcag2a, wcag2aa, wcag21a, wcag21aa, wcag22aa):

1. **`aria-required-attr`, critical.** Inquiries (probably every DataTable screen): the column resize handles are `<span role="separator" tabindex="0" aria-label="Resize the Person column">` with no `aria-valuenow`. A focusable separator is a slider-style widget and needs `aria-valuenow`, `aria-valuemin`, `aria-valuemax`. Either supply them, or make it a non-focusable decoration and give keyboard users another way to resize (or drop keyboard resize).
2. **`label-content-name-mismatch` (WCAG 2.5.3 Label in Name), serious.** The accessible name does not contain the visible text, which breaks voice control ("click Morgan Ashby"). Affected:
   - account menu trigger: `aria-label="Signed in as Morgan Ashby, Owner. Open your menu"`, visible text "MA / Morgan Ashby / Owner, all cities". The avatar initials "MA" are visible text that is not in the label. Seen on every screen.
   - notifications button: `aria-label="Updates, 12 new"`, visible text "9+" (the badge).
   - Inquiries owner buttons: `aria-label="Looked after by: Jonah Pell"`, visible text includes the avatar initials ("JP") that are not in the label.
   Fix: mark avatar initials and badge counts `aria-hidden` inside the button (the label already carries the meaning), or put the visible text at the start of the label. The first of these is the smallest change.
3. **`definition-list` and `dlitem`, serious.** Dashboard KPI tiles: `<dl class="grid ...">` has `<div><a>` and `<div>` children that are not `<dt>`/`<dd>` groups, and the four `<dt>` ("Money earned", "Jobs finished", "People who booked", "Typical first reply") are inside wrapper divs that are not a direct child of the `<dl>`. Allowed: `<dl><div><dt/><dd/></div></dl>` only. Restructure the tile so the `dt` and `dd` are the only children of each div, and move the link outside the `dl` or wrap it differently.

**Tests (all written):**
- `e2e/tests/a11y.spec.ts` "no violations beyond the known, handed-off ones": active and passing. It ignores only the four rule ids above, so anything new fails.
- `e2e/tests/a11y.spec.ts` "no violations at all" (8 tests): `test.fixme` until these are fixed.
**Acceptance:** remove `KNOWN_RULES` and the `.fixme` from the strict tests; all 8 pass.
**Not checked by axe (needs a human):** focus order, screen-reader announcements, motion. Axe covers roughly a third of WCAG criteria.
**Link:** roles/qa/reports/2026-12-07-phase1-smoke.md
