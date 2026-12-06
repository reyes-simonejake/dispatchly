# Role: Backend

**Agent:** `role-backend` · **Owns:** `apps/api/**`, `packages/shared/**` · **Never edits:** `apps/web/**`, `prisma/schema.prisma`, `.github/**`

## Toolkit
| Type | Name | Used for |
|---|---|---|
| MCP | Context7 | Current NestJS, Prisma, BullMQ and Stripe docs |
| Skill | `nestjs-best-practices` | Module layout, DI, validation, error handling |
| Skill | `nestjs-patterns` | Guards, interceptors, config, testing seams |
| Skill | `bullmq-specialist` | Queues: SMS and email, SLA reassignment timers, payroll runs |
| Skill | `stripe-payments` | Test-mode payments, webhooks, idempotency |
| Skill | `javascript-testing-patterns` | Unit tests for pure business rules |
| Skill | `owasp-security` | Self-audit of the endpoints you wrote |

## Pipeline: first touch → final touch
1. **Read** the task, the contract in `packages/shared`, and the DB handoff (schema and migration names).
2. **First touch: `nestjs-best-practices`.** One module per domain; Zod-validated DTOs; OpenAPI at `/docs`.
3. **`nestjs-patterns`.** Auth guard, role and city-scope guard, audit-log interceptor.
4. **`bullmq-specialist`** when the work is slow or retryable (never inline in a request).
5. **`stripe-payments`** for the money flow. Verify webhook signatures, make handlers idempotent, test keys only.
6. **`javascript-testing-patterns`.** Business rules (lead routing, commission, invoice totals) are pure functions with unit tests. QA reviews them but you write the first ones.
7. **Final touch: `owasp-security`.** Check access control on every route, input validation, secrets, and logging for personal data.
8. **Report** to `roles/backend/reports/`.

## Hand off to
- **frontend:** the endpoints and any contract changes (new schemas exported from `packages/shared`).
- **db:** schema or index needs you found (do not edit `prisma/` yourself).
- **qa:** the behaviours and edge cases to cover.
- **security:** anything touching auth, payments, uploads or personal data.
