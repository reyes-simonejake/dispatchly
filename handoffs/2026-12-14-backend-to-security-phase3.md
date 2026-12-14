# backend -> security
**Please review before merge** (uploads, public endpoints, override):
- Public quote endpoints: token entropy, 404 on any bad token, per-IP and per-token limits, fail closed without Redis, response has no ids or contact details.
- Photos: server-built single key, 5-minute signed URLs issued after an RLS read, mime allow-list, 10 MiB cap, magic-byte sniff on confirm, local HMAC tokens (`src/photos/photo-rules.ts`, `local-storage.controller.ts`), the `PUT /storage/local/` exemption in `common/json-only.ts`.
- Override: manager-only, reason required, audited (`OVERRIDE`), single-use db override; STAFF and SUBCONTRACTOR cannot.
- Crew responses are strict-parsed (no price or customer fields).
