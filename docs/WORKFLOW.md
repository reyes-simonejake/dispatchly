# Workflow: how the roles work and hand off

Six roles. Each is a Claude Code agent defined in `~/.claude/agents/role-*.md`, with its own skills, MCPs and file ownership. Each role's detailed steps live in `roles/<role>/WORKFLOW.md`.

## The loop (every role, every task)

```
 READ        the task + the contract (packages/shared, prisma/schema.prisma) + any handoff addressed to you
   ↓
 FIRST TOUCH the first skill in your role file: it frames the work
   ↓
 BUILD       the middle skills, in order
   ↓
 FINAL TOUCH the last skill: it audits your own output
   ↓
 REPORT      write roles/<role>/reports/<date>-<task>.md  (template below)
   ↓
 HAND OFF    if the report lists "needs", copy it to handoffs/<date>-<from>-to-<to>.md
```

A role may only edit files it owns. If it needs a change elsewhere, it hands off. It never reaches across the boundary.

## Ownership

| Role | Owns | Reads but never edits |
|---|---|---|
| frontend | `apps/web/**`, `apps/site/**`, `packages/ui/**` | `packages/shared` |
| backend | `apps/api/**`, `packages/shared/**` | `prisma/` |
| db | `prisma/**` | `apps/**` |
| qa | `**/*.spec.ts`, `**/*.test.ts(x)`, `e2e/**` | everything |
| devops | `.github/**`, `Dockerfile*`, deploy config, root scripts | `apps/**`, `prisma/` |
| security | nothing (read-only) | everything |

## Standard handoff order

```
 db ──► backend ──► frontend ──► qa ──► security ──► devops
  │        │            ▲         │         │
  │        └────────────┘         │         │
  │      (API/contract needs)     ▼         ▼
  └── schema needs ◄──────── bug reports / findings go back to the OWNING role
```

- **Contract first.** `prisma/schema.prisma` and `packages/shared` change before any feature code does.
- **Frontend and backend may run in parallel** once the contract is merged. Frontend uses the mock layer until the endpoint lands.
- **QA never fixes production code.** It writes a failing test and reports the bug to the owner.
- **Security only reports.** Findings go to the owning role with severity, location, attack scenario and fix.
- **DevOps comes last on a feature**, and first in Phase 0 and Phase 6.

## Report template

Save as `roles/<role>/reports/YYYY-MM-DD-<task>.md`:

```md
# <role>: <task>
**Status:** done | blocked | partial
**Skills used (in order):** ...
**MCPs used:** ...
**Files changed:** ...
**Verified:** what you ran or looked at, and the result (commands, screenshots, test output)
**Contract changes:** none | list
**Needs from other roles:** none | role: what, why
**Risks / open questions:** ...
```

## Handoff template

Save as `handoffs/YYYY-MM-DD-<from>-to-<to>.md`:

```md
# <from> → <to>
**Task:** one sentence
**Why:** what is blocked without it
**Exact change needed:** schema / endpoint / bug repro / finding
**Acceptance:** how the sender will know it is done
**Link:** the report that raised it
```

The receiving role moves the file to `handoffs/done/` when finished and links its own report.

## Git rules
- One branch per task, named `<role>/<task>`, based on `main`.
- **Never stack PRs.** After a PR merges, rebase the next branch on `main`.
- Conventional commits (`feat:`, `fix:`, `test:`, `chore:`).
- Contract changes (`packages/shared`, `prisma/`) go in their own small PR first.
