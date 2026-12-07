# Frontend report: Philippine demo data (2026-12-07)

- Live mock leads now get `lead-<n>` ids (highest existing + 1), shown as `LD-<n>`; no more `LD-LIVE-<timestamp>`. Jobs and invoices never used that style.
- `apps/web/src/mocks/fixtures.ts`: cities (Santa Aurelia, Port Marisol, Tanaw Bay, San Isidoro), people, crews, streets with barangays, companies, `+63 9xx xxx xxxx` phones, `example.ph` emails, company "Lumbayan Demo Cleaning Co.". Counts, statuses and amounts unchanged. City ids renamed (`city-santa-aurelia` etc.); user ids kept.
- Saved-view placeholder and a CSV test string updated.
- E2E exception (separate commit): only strings for names, city names, city ids and persona keys in `e2e/tests/access.spec.ts`, `e2e/fixtures/personas.ts`, plus `e2e/tests/smoke.spec.ts` (it asserts the same persona names, so it would fail otherwise). `a11y`, `flows` and README untouched.
- No postal-code field exists in the mock data model, so none was added.
