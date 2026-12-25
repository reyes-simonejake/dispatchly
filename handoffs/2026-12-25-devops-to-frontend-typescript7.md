# devops → frontend
**Task:** Remove the `baseUrl` option from `apps/web/tsconfig.json` and `apps/web/tsconfig.app.json`.
**Why:** TypeScript 7 removed it, so Dependabot PR #110 fails web typecheck and build (`TS5102`). Not urgent.
**Exact change needed:** delete `baseUrl` and keep the `paths` aliases relative (`./src/*`).
**Acceptance:** web typecheck and build pass on TypeScript 5.9.3, and `TS5102` is gone on 7.x.
**Link:** `roles/devops/reports/2026-12-25-payments-env.md`
