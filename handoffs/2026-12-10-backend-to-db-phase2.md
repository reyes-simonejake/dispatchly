# Backend to db: requests

1. `app_system_company_ids()` (SYSTEM only) so the SLA sweep can register a repeating job for every company at boot, not only after a lead is routed.
2. A `messages` / notifications table (Phase 4). Today "manager notified" is a NOTE row in `lead_events`.
3. TOTP: a decryption key path (or verification function) so enrolled accounts can log in. Today they get 401 `totp_not_supported`.
