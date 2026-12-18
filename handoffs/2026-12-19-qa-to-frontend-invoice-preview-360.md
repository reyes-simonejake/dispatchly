# qa -> frontend
**Task:** the invoice print preview is wider than its dialog on a 360px phone when a line has a very large amount.
**Where:** `apps/web/src/components/invoices/print-preview.tsx` (`InvoicePaper`, the 4 column lines table with `whitespace-nowrap` amounts).
**Test:** `e2e/tests/invoices.spec.ts`, "hostile data: the preview dialog holds the paper without its own sideways scroll" (`test.fail`: green while the defect exists, red the day it is fixed; then remove `test.fail`).

**Repro (mock mode)**
1. Viewport 360x800, open `/invoices?data=hostile`.
2. Open the first invoice row (INV-LIVE-..., a 21M peso line), press "Preview and print".
3. The dialog (`role=dialog`, name "Preview") has `scrollWidth` 390 against `clientWidth` 328: the paper (article) ends at x=383 while the dialog ends at x=339, so the dialog scrolls sideways. The page itself does not scroll.

**Expected:** the paper fits the dialog (let the amount columns wrap or shrink, or give the lines table its own scroll area), as on normal data where it fits.
Severity: low (extreme amounts only). The list and the detail sheet are fine at 360px with the same data.
