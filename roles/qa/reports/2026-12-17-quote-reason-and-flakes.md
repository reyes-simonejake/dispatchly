# qa: quote discount reason and address (real API and mock), three e2e flakes, customers sheet
**Status:** done. Full post-merge real run did not finish on this machine (see "Not verified"). No production code changed.
**Skills used:** javascript-testing-patterns, playwright-best-practices, typescript-e2e-testing
**Files changed:** `e2e/real/quotes.spec.ts`, `e2e/real/reopen.spec.ts`, `e2e/real/manager-screens.spec.ts`, `e2e/real/crew-screens.spec.ts`, `e2e/real/customers-sheet.spec.ts`, `e2e/tests/quotes.spec.ts`, `e2e/tests/phase3.spec.ts`, `e2e/fixtures/jobs.ts`, `e2e/fixtures/real.ts`, `e2e/README.md`, this report.

## 1. Quote reason and address, real API (`e2e/real/quotes.spec.ts`)
The discount test now sends a reason and checks it comes back and is absent from the public page. New cases (13): discount without reason (422 `discount_reason_required`), reason without discount (422 `discount_reason_without_discount`, 0 and omitted), 2 chars, blank, 501 and NUL (400), 3 and 500 chars accepted; own address 201 and hidden from the public page; other customer's, other city's and unknown address give the same 422 `address_not_found` with identical detail, in create and in PATCH; STAFF address 403 `quote_address_needs_manager` and discount still `quote_needs_manager`, STAFF cannot list addresses (403); STAFF reading a manager's quote on their own lead sees `addressId` but not the street or access notes; PATCH on a draft recalculates (12% VAT) and drops the reason at discount 0; PATCH pairing rules, empty body 400, other city 404; sent quote PATCH is 409 `quote_frozen` and unchanged; booking defaults to the quote's address, a sent saved address wins, a typed new one wins, no address anywhere is 422 `address_required` and leaves nothing behind, both ids is 400.
Mock-mode cases (after #87): `e2e/tests/quotes.spec.ts` (reason field only with a discount, empty and 2-char messages, field stops at 500, 500 accepted, trimmed reason sent and shown in the summary, no `discountReason`/`addressId` without them, address picker sends `addressId` and the booking sheet preselects it, cleaner has no quotes screen) and `e2e/tests/phase3.spec.ts` (reopen clash: dialog stays open, names who is busy, "Reopen anyway" needs 5+ chars, resends the same reason plus `override`). The reopen clash is staged on the page's fetch because the mock has no seeded clash for a finished job. Handoff cases 3 (STAFF quote form: the cleaner cannot open Quotes in the demo) and the real-API 422 under the picker are covered at API level only.

## 2. reopen.spec "exactly 3 and exactly 500" (and :224 on #87): collision, not rate limit
CI run 50015833789: reopen answered 409 `schedule_conflict` DOUBLE_BOOKED with Dindo Bautista (the partner person) against a job at 2027-09-20 03:34Z. Cause: `farStart()` picked a random working-hours slot; two tests (or a rerun) can land within 2 h of each other, `bookJob` silently books with an override on 409, and the later reopen is checked again and is refused. Same cause for #87's `:224` (an override was "needed", so the audit row had an OVERRIDE). Not a 429, not clock dependent.
Fix: `freeWorkingStart(userId, min, max)` in `fixtures/jobs.ts` reads the person's jobs as owner and only returns a slot with nothing (except cancelled) within 3 h either side. Proof: with the window squeezed to 40 to 55 days the old code failed exactly that test 2 of 2; the new code with a 40 to 70 day window passed. The rate limit on the crew route was not involved.

## 3. manager-screens calendar drag (:71 on #84): grabbed a block that had not started to slide
The CI trace shows drag 3 pressed at x=743, y=400, which is the dragged (11 AM) position in the second lane, not the 3 PM block in lane 0 (y=346). The old `settled()` compared the box on two animation frames; on a slow runner the block's `left/top` transition had not started yet, so both frames showed the old place. Reproduced deterministically by adding `transition-delay: 900ms` to the blocks: old helper 3 of 3 failed at the exact same line (conflict dialog not visible); new helper 3 of 3 passed. Fix: `settled()` also waits for `getAnimations().length === 0`, and `restsAt()` waits until the block is back at the place and lane it had before the refused move. Also settled before drag 2. Without the delay trick CPU throttle 4x, 8x and 16x (10 repeats) did not reproduce it.

## 4. customers-sheet: the old `test.fail` was masking the fix
With #87's web code the old test still failed (its "list landed" wait looked for the Customers table by role, which a modal sheet hides), so `test.fail` kept "passing". It also held "page 2", which does not exist with fewer than 100 customers per city. Now: the list request is held at a gate, released after typing, and the test asserts the sheet stays open with its text. `test.fail` removed (as requested).

## 5. crew-screens:145 on #87 (REGRESSION #72): test-side relative count, app blip not excluded
Trace: only two ticks were sent and both saved; the screen then showed 3 needed of 5 (2 done), but the test had read a count of 5 before the second click and waited for 4, which can never be reached. Not a 429 and not the checklist rate limit (both PATCHes 200). I could not reproduce it (16 runs at 1x and 8x, 8 at 20x). The test now ticks to absolute counts (`left` from total-1 down to 1) instead of "count I just read minus one". Possible app side (not proven): the count read as 5 right after 4 was shown means the list briefly showed the pre-tick state; the likely window is a refetch (the one after `start`) finishing around the first optimistic tick. If frontend wants to look: `components/crew/crew-job-page.tsx` `tick.onMutate` after `cancelQueries`. Nothing handed off as a defect.

## Verified (counts)
| What | Result |
|---|---|
| Real project, fresh seed, before merging main (2 runs) | 106 passed, 4 skipped (no Redis binary), 0 failed, twice |
| Quotes spec alone, real API | 20 passed |
| Reopen + crew specs after merging main | 22 passed |
| Calendar drag, CPU throttle 4x/8x/16x, 6/6/10 repeats | all passed |
| New mock cases, each alone against the mock | 6 passed |
| `tsc --noEmit` in `e2e` | clean |

## Not verified
- A full real-project run AFTER merging main (#86, #87): four attempts on this laptop stalled or timed out (load average 20 to 38 from other agents' processes, the Vite start timed out once), none ended in a test failure; the CI of this PR is the proof.
- The full mock suite: 38 to 45 tests passed and the rest did not run before the machine stalled; only the new and related mock tests were run alone. CI runs it.
- A real GitHub runner; slow runners were simulated with CPU throttling and with a transition delay only.
