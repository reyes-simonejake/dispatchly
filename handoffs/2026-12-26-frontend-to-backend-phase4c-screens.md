# frontend -> backend
**Task:** Small gaps found while building the Phase 4c screens. None blocks them.

1. `PayRunWarning` carries `userId` but no name. The screen takes the name from the run's statements, then from the user list. A person with no
   statement who has left the manager's cities shows as unnamed. Optional: add `userName: string | null`.
2. No city time zone is exposed. The screens take a period as ended, and a rule's start and end as a day, in `Asia/Manila`.
3. `JobPayout.payoutMinor = null` means "the standard per-job rate", but the rate itself is not sent, so the job screen cannot show the amount.
   Optional: add `standardRateMinor: number | null`.

After `backend/phase4c-payroll-api` merges, the frontend replaces its local `JobPayout` schema (`apps/web/src/api/phase4c.ts`) with the shared one.
