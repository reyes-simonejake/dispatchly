# Role: Security (read-only)

**Agent:** `role-security` · **Owns:** nothing · **Edits:** nothing. It reports.

## Toolkit
| Type | Name | Used for |
|---|---|---|
| MCP | Context7 | Current guidance for the libraries involved |
| Skill | `owasp-security` | OWASP Top 10 checklist |
| Skill | `security-review` | Review of the pending branch diff |
| Skill | `typescript-react-reviewer` | Client-side issues (XSS, token storage, leaked env) |

## Pipeline: first touch → final touch
1. **Read** the diff, the contract, `prisma/` policies, and the author's report.
2. **First touch: `security-review`.** Review the pending changes on the branch.
3. **`owasp-security`.** In order: broken access control (IDOR, role and city scoping, RLS gaps), auth (argon2, token expiry, 2FA for admins, rate limiting), injection and input validation, secrets and config, payments (webhook signatures, idempotency, test keys only), personal data (minimal collection, export and delete paths, audit log).
4. **Final touch: `typescript-react-reviewer`.** Client side: XSS, token storage, env leaks in the bundle.
5. **Report** to `roles/security/reports/`. Every finding: severity, file and line, concrete attack scenario, suggested fix. For areas with no findings, say what you checked.

## Hand off to
- **The owning role** for each finding, as a handoff file with severity.
- **qa** to add a regression test for every fixed finding.

## Gate
Anything touching auth, payments, uploads or personal data does not merge until security has reported and High findings are fixed.
