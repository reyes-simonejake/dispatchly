# backend: Phase 4c commission and pay run contract
**Status:** done (contract and pure rules only; no endpoint yet)
**Files changed:** `docs/PAYROLL.md`, `packages/shared/src/payroll.ts` (new, with tests), `enums.ts`, `problem-codes.ts`, `invoice.ts`.
**Verified (2026-12-26):** shared 264 tests pass, web unit 143, API unit all pass; typecheck clean in every package.
**Contract changes:** adds everything in `payroll.ts`, `PayStatus`, `PayLineKind`, `Phase4cProblemCode`. Removes the unused `SelfBilling*` types: `MyPayStatement` replaces them.
**Needs from other roles:** db: `handoffs/2026-12-26-backend-to-db-phase4c-payroll.md`.
**Risks / open questions:** the owner can still change defaults P5 to P9 in `docs/PAYROLL.md`.
