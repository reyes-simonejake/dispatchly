# backend → security
**Task:** Review the 4b payments API against `docs/PAYMENTS.md` section 14 (API items 1 to 12).
**Why:** Payments need a security review before merge.
**Exact change needed:** start with `webhook-front-door.ts`, `webhook-verify.ts`, `payment-event.service.ts`, `refunds.service.ts` and `DbContextService.runWithoutContext`. Please check the card-only change: `allowed_payment_method_types` filters what the dashboard enables, where `payment_method_types` was a fixed list.
**Acceptance:** a verdict and any findings in a security report.
