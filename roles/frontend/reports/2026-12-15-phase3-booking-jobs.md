# Phase 3 front end: booking, scheduling, jobs, crew view, public quote

Branch `web/phase3-booking-jobs`. Owned files only (`apps/web`).

## What was built
- Calendar (day/week) with drag reschedule and a keyboard alternative (Space, arrows, Enter; "Change time" form in the job sheet). A 409 `schedule_conflict` opens a dialog listing the clashes per person. Managers can book anyway with a required reason (5 to 500 chars), which repeats the same request with `override`. Others only see why it is refused.
- Job board that follows the one-step state machine. DONE is blocked with a plain message listing open required steps. Reopen (DONE to IN_PROGRESS) is manager only. PAID is set by payment, not by dragging.
- Booking sheet from an accepted quote, with crew suggestions and the API's explanation string, and an outside-service-area warning with "Book it anyway".
- Crew view at `/today` and `/today/:jobId` for 360px: checklist, photos (announce, PUT to the server-built URL, confirm; type and size limits shown), notes, start and finish in a fixed action bar with 44px+ targets. No price, billing, other crews or payroll is rendered.
- Public quote page `/quote/:token`: open, accepted, declined, expired and unknown-token states; accept by typing a name; decline with optional reason. noindex and no-referrer. Deposit comes from `depositMinor`.
- Real-API client (`api/phase3.ts`) alongside the mock layer. The mock enforces the same rules and has seeded tokens `demo-open`, `demo-expired`, `demo-accepted`, `demo-declined`.

## Skills
- ui-ux-pro-max, frontend-design, impeccable: layout, 44px targets, state copy, action bar and calendar clash treatment (dashed outline, no extra hues).
- react-patterns, typescript-react-reviewer: split JobsScreen into role branches (rules-of-hooks fix), removed ref-in-render in the schedule guard, no effects for derived state.
- tanstack-query-best-practices: query keys per resource, optimistic patches with rollback, signed photo URLs with staleTime 4 min and gcTime 0.
- tailwind-v4-shadcn: added shadcn `alert` and `progress`; tokens only, no new colours.
- web-design-guidelines: labels, focus, aria-live statuses, break-words on long names.
- dataviz: not relevant (no charts).

## Verified in the browser (Playwright, dev server on 5340, stopped after)
- 360: quote open and expired, crew Today, crew job (start, checklist ticks, finish blocked message then enabled, photo wrong type rejected, PNG uploaded), booking sheet.
- 768/1280: board in normal, empty and hostile data; calendar; keyboard drag into a clash, dialog, reason validation, override success.
- Fixed from this pass: action bar overlapping the bottom tabs, disabled Finish looked enabled, swap-assignee clash named the wrong person, retry after a refused move failed with 404.
- Not yet looked at: week view at 360 and the board DONE-blocked dialog by drag were covered by unit rules only.

## Checks
typecheck, lint (0 errors), 55 unit tests, build, mock-gating test, contrast (68 pairs, 0 failing).

## Limitations
- Calendar and board show a multi-crew job under its lead only.
- Cross-row move is reschedule, assign, unassign (reversed on failure); old person is not rechecked.
- No staff UI to create or send quotes yet.

## API needs (for backend)
See `handoffs/2026-12-15-frontend-to-backend-phase3.md`.
