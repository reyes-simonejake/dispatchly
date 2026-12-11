# qa → frontend
**Task:** web defects found running the app against the real API (mock off). Screenshots in `roles/qa/screenshots/real-api/`.
**Why:** `pnpm --filter @dispatchly/e2e e2e:real` (opt-in) covers the working path; the items below are what it found. Report: `roles/qa/reports/2026-12-12-real-api-smoke.md`.

| # | Sev | Defect | Test |
|---|---|---|---|
| F1 | Medium | A partner team signs in to a permission-denied page whose "Go to your home screen" link goes to the same page | `real/states.spec.ts` (`test.fail`) |
| F2 | Low | A cleaner who was handed a lead is shown the first owner's routing text under their own name | `real/story.spec.ts` (`test.fail`) |
| F3 | Low | The "Live, Updated just now" pill stays green when the API cannot be reached | none |
| F4 | Low | Signing out leaves the previous user's `?q=` and `?open=` in the address, and the next user opens on them | none |
| F5 | Low | Wrong or misleading wording (see below) | none |

**F1.** Repro: sign in as `dindo.bautista.20@example.test` (partner team, seed password). `homePath` returns `/leads` for every role in real mode (`apps/web/src/lib/nav.ts:61`), and partner teams may not open it. Result: "You can't open the Inquiries page", the pill says "Connecting..." for good, and the link `href="/leads"` loops. Needs a screen a partner team may use, or a plain "nothing here for your role yet" state with sign out. Screenshot `sub.png`.
**F2.** Repro: reassign a lead as a manager, then sign in as the new owner. Under "Looked after by <new owner>" the text reads "Assigned to <first owner> in 0s...". The reassignment is correctly hidden from cleaners by the database, so the newest routing line they can see belongs to someone else. Show no explanation when the newest visible decision is not about the current owner, or say "Handed to you". Screenshot `staff-owner.png`.
**F3.** Repro: signed in, abort every API request, open Customers: the error state is right ("We couldn't connect") but the top bar still says "Live Updated just now". Screenshot `down.png`.
**F4.** Repro: sign in, open `/customers?q=Quinn`, sign out, sign in as someone else: they land on `/customers?q=Quinn`. A shared computer shows the last person's search and opened record id. Clear the query string on sign-out.
**F5 (copy).**
- After a failed customer load the panel says "We couldn't load the full record" with "Something went wrong on our side. Check your internet connection and try again." Those two sentences contradict each other when the cause is a server error (`merged.png`).
- The booking form tells a visitor blocked for an hour to "wait about a minute" (backend B3 sends no `Retry-After`; do not promise a minute without one). Also promises "usually within 15 minutes" at night, when the reply clock starts at 08:00.
- The customer history says "Lead received", "Lead assigned", "Lead update" while every other screen says "inquiry".
- A customer with a replied inquiry still gets "Open their waiting inquiry".
- After a merge the screen asks for the retired record once more and logs four 404s (cosmetic).
**Checked and fine:** sign-in errors keep the email and clear the password; tokens are not in storage; refresh, expiry, reuse warning and sign-out screens; other city's inquiry and customer ("You can't open this ..."); the unreachable-API state and its retry; booking form validation and 429 state keep what was typed; utm and gclid arrive at the API and show as source and click id; axe (serious and critical) is clean on sign-in and the inbox.
**Acceptance:** remove the `test.fail` lines of F1 and F2; `pnpm e2e` stays 132 green.
**Link:** roles/qa/reports/2026-12-12-real-api-smoke.md
