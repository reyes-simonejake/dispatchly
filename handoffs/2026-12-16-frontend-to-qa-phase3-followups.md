# frontend -> qa: Phase 3 follow-ups (branch web/phase3-followups)

Selectors and behaviour that changed. e2e/ is yours; nothing there was touched.

1. Reopen a finished job (job board and job detail sheet) now opens a dialog `[data-testid="reopen-dialog"]` with a required reason:
   textarea `#reopen-reason` (label "Why are you reopening it?"), 3 to 500 characters. Buttons: "Reopen the job" (submit) and "Keep it finished".
   The old board dialog button "Yes, reopen it" is gone; the sheet's "Reopen job" no longer reopens at once, it opens this dialog.
   Wire: `POST /jobs/:id/reopen { reason }`. The mock answers 422 under 3 characters and 400 for a NUL character.
2. Crew "I'm finished" is disabled while any checklist tick is still being saved (a status line "Saving your last tick…", `#finish-saving`).
   Tests no longer need to wait on the server for a quick tick then finish; wait for the button to be enabled.
3. The booking sheet (`/jobs?new=1`) is mounted once above the list, so it is not rebuilt when the jobs finish loading. Cause was not a navigation:
   the header holding the sheet moved between the loading, table, board and empty layouts and remounted. Typed values now survive.
4. Mock calendar cross-row move: the clash dialog (`[data-testid="conflict-dialog"]`) already opens in mock mode via the keyboard path (M, ArrowUp, Enter);
   I could not reproduce "only warns". The board shows the optimistic move behind the dialog until you choose; Escape or "Choose another time" puts it back.
5. SEC-32 (on PR 71): hidden crew address shows `[data-testid="crew-address-hidden"]` on the card and the job page; no Directions link while hidden.
