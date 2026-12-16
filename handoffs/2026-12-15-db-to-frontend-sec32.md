# db -> frontend
**Task:** crew view when the address is hidden (SEC-32). Branch `db/sec32-address-window`. Depends on backend returning `address: null` and `site: { visible, opensAt, closesAt }` (see `handoffs/2026-12-15-db-to-backend-sec32.md`). Plain language, PHP/Manila time, no jargon.

**Rule for the user:** a crew member sees the address, the contact and the access notes of a job only from 24 hours before it starts until 48 hours after it is finished or cancelled. Everything else about the job (service, time, checklist, photos, status) stays visible. Do not hardcode 24 or 48: show the times from `site.opensAt` and `site.closesAt`; if the copy names a number of hours, derive it (`scheduledStart` minus `opensAt`, and 48 from the backend only if it sends it), so a change in the database changes the screen.

## Rendering (job card, job detail, "navigate" button)
- **Address hidden, job not started yet** (`site.visible === false`, `opensAt` in the future): replace the address block with a calm placeholder, not an error: lock icon, "Address shows 24 hours before the job" in text built from the time, for example "Address shows tomorrow at 9:00 AM" / "Address shows on Mon 16 Dec, 9:00 AM" (local city time zone from the job). Disable the Navigate / Call buttons (render disabled with the same explanation as a tooltip and `aria-describedby`, not removed, so the layout does not jump).
- **Address hidden, job already finished or cancelled** (`closesAt` in the past): "Address is no longer shown. It is hidden after a job ends, to protect the customer's privacy." Same lock treatment, no buttons. Do not show the street or any part of it, not even the postcode or city line, anywhere (list row, map, calendar, notifications).
- **Address visible** (`site.visible === true`): as today. If `closesAt` is set and within 12 hours, optionally a small hint "Address visible until Mon 9:00 AM". Not required.
- **Site contact and access notes** follow the address: when `address` is null show nothing for them (no "no contact" text, which would suggest there is none). Gate codes must never be cached in the client after the window closes: do not persist `address` in local storage or the service worker cache beyond the session, and clear it when `site.visible` turns false on refetch.
- **List (today / week):** the row keeps service, time and status; the second line shows the area text only if it is part of `address` (so nothing) and otherwise the same short placeholder "Address shows 24 hours before". Do not leave an empty gap.
- **Refetch:** the window opens by the clock, so refetch the job when `opensAt` passes (a timer for the next `opensAt` / `closesAt` on screen, plus the normal focus refetch), otherwise the placeholder lingers.
- **Mock/demo mode:** keep it working: give the mock crew jobs `address: null` and `site` for a job tomorrow so the placeholder can be shown and screenshotted; keep one job today with the address visible.
- **Accessibility:** the placeholder is text, not only an icon; contrast as elsewhere; the disabled buttons announce why.
- **Managers' screens are unchanged.**

## Copy (ready to use, edit tone as needed)
- Before: "Address shows at {time}." with a small line "To protect customers' privacy, the address appears shortly before the job." (the example "Address shows 24 hours before the job" is fine if the number is derived as above)
- After: "Address no longer shown. To protect customers' privacy, it is hidden after a job ends."
