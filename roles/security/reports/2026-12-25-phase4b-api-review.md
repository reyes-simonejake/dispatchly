# security: Phase 4b payments API review (PR #111)

**Status:** done
**Skills used (in order):** `owasp-security` (A01, A04 to A10), `security-review` (diff `origin/main...HEAD`), `typescript-react-reviewer` (nothing to review: no web code)
**MCPs used:** none
**Files changed:** this report only.
**Scope:** PR #111 at `ac0f63f`, against `docs/PAYMENTS.md` section 14 "API" (12 items), with the migration of PR #107 (`20261219000300`) applied on top.
**Contract changes:** none
**Needs from other roles:** backend: SEC-54 to SEC-57 before merge, SEC-58 to SEC-60 in the same PR or the next. qa: regression tests for each.
**Numbering:** starts after SEC-53, the highest number on any remote branch. If a parallel review also used SEC-54 and up, renumber one of them.

## Verdict: FIX FIRST

No Critical or High finding. I could not forge an event, cross a city or company, replay a key onto another target, refund more than the payment in our books, or act with a revoked token. But two paths can end with money moved twice (SEC-54, SEC-55), one refund is sent after the ADMIN was told it was unavailable (SEC-57), and the documented pay-link retry cannot work against real Stripe (SEC-56). The fixes are small.

| ID | Sev | One line | Reproduced | Gate |
|---|---|---|---|---|
| SEC-54 | Medium | A 401 or 403 from Stripe on a refund **retry** marks the refund FAILED although the first attempt may have paid out; a second refund then goes out | yes, fake provider | before merge |
| SEC-55 | Medium | Cancel closes the payment even when the session is still **open** at Stripe; the customer can still pay | yes, our side; the Stripe trigger is not verified | before merge |
| SEC-56 | Low | A pay-link retry sends a different `expires_at` under the same Stripe key, so it always fails | yes, real SDK against a local stand-in | before merge |
| SEC-57 | Low | With payments off, a card refund answers 503 but stays PENDING, blocks the balance, and is sent later | yes | before merge |
| SEC-58 | Low | `/webhooks/stripe/` and `/Webhooks/Stripe` reach the handler with no rate limit at all | yes | follow-up |
| SEC-59 | Low | The same key used at once on two targets answers 409 `unique_violation`, not 422 `idempotency_key_reused` | yes | follow-up |
| SEC-60 | Info | Database down answers 500, not the documented 503; a refused Checkout URL answers 422 to the user | yes | follow-up |

## Findings

### [MEDIUM] SEC-54: An auth error on a refund retry is treated as "nothing was refunded" (CWE-841, A10:2025)
- **Where:** `apps/api/src/payments/stripe-payment-provider.ts:16`, `apps/api/src/payments/refunds.service.ts:97-98`.
- **Scenario:** the ADMIN refunds PHP 2,000. Stripe makes the refund but the answer times out (202, PENDING). Before the webhook arrives, the Stripe key is rotated or restricted. The ADMIN retries with the same key and Stripe answers 401. We mark the refund FAILED and say "Nothing was refunded." The ADMIN starts a new refund and Stripe pays again.
- **Reproduced:** answers 202, 503, 201; two refunds of 200000 at the fake provider; our rows FAILED and PENDING. Partial refunds only: Stripe itself refuses more than the charge.
- **Fix:** a 401 or 403 says nothing about an earlier attempt, so make it an unknown outcome:
  `const REFUSED_TYPES = new Set(["StripeInvalidRequestError", "StripeCardError"]);`
  Update the expectation at `apps/api/test/unit/payments.test.ts:134`. The refund then stays PENDING and the webhook or the sweeper resolves it.

### [MEDIUM] SEC-55: Cancel closes a link that Stripe still has open (CWE-754, A10:2025)
- **Where:** `apps/api/src/payments/pay-links.service.ts:160`, `apps/api/src/payments/stripe-payment-provider.ts:81`.
- **Scenario:** Stripe refuses `sessions.expire`, the provider falls back to `retrieve`, and that returns `open`. `cancel` only stops on `complete`, so it closes the payment as `cancelled`. The Stripe page still works. The manager takes cash, the customer also pays by card, and the customer has paid twice.
- **Reproduced:** cancel 200, cash 201, then the paid event gives only an `ORPHAN_PAYMENT` anomaly. **Not verified:** when real Stripe refuses to expire an open session. The SDK says open sessions can be expired, so this should be rare.
- **Fix:** after the `complete` check, add
  `if (state !== "expired") throw paymentsUnavailable("The link could not be cancelled yet. Try again in a minute.");`

### [LOW] SEC-56: The same-key pay-link retry can never succeed (CWE-694)
- **Where:** `apps/api/src/payments/pay-links.service.ts:99` (`linkExpiresAt(Date.now())`).
- **Scenario:** Stripe times out on create. The user is told to "try again with the same request". The retry sends the same Stripe key with a later `expires_at`, and Stripe refuses a reused key with different parameters. The user gets 503 on every retry; after about 5 minutes the payment closes and only a new key works. No money is at risk. `docs/PAYMENTS.md` section 6 step 3 promises the opposite.
- **Reproduced:** SDK 23.4.0 against a local server applying that rule: `StripeIdempotencyError`, 503 then 503. The repo's fake ignores parameters, so the existing test passes.
- **Fix:** `expiresAt: linkExpiresAt(Date.parse(payment.createdAt))`. A retry is allowed for 23 hours, so at least 58 minutes remain, above Stripe's 30-minute minimum. Make `FakePaymentProvider` refuse the same id with different input.

### [LOW] SEC-57: Payments off: a refund is refused to the user but kept and sent later (CWE-841)
- **Where:** `apps/api/src/payments/refunds.service.ts:79-82` (the check runs after the row is committed); `payment-sweeper.service.ts:96`.
- **Scenario:** the Stripe keys are removed. An ADMIN asks for a card refund and gets 503 "not available right now". The PENDING row stays and blocks other refunds (409). The comment says the sweeper fails it after 24 hours, but the sweeper skips refunds while payments are off. If the keys return within 23 hours, the sweeper sends the refund, even if the ADMIN has since paid the customer back another way.
- **Reproduced:** all of it, including the late send.
- **Fix:** in `prepare`, before `tx.refund.create`: `if (isCard && !this.config.PAYMENTS_ENABLED) throw paymentsUnavailable(...)`. Keep the later check for replays.

### [LOW] SEC-58: Path variants skip the webhook limiter (CWE-770, A06:2025, reopens part of SEC-47)
- **Where:** `apps/api/src/payments/webhook-front-door.ts:18` (exact match); `webhooks.controller.ts:40` (`@SkipRateLimit()`).
- **Scenario:** Express ignores case and a trailing slash, so the variants reach the controller without the front door, and the controller opts out of the global limit. Anyone can send unlimited requests, each writing a warning line. Nothing can be applied: the body is not a Buffer, so even a correctly signed event gets 400, and bodies stay capped at 32 KB.
- **Reproduced:** 650 requests: exact path 600 x 400 then 50 x 429; each variant 650 x 400.
- **Fix:** replace `@SkipRateLimit()` with `@RateLimit({ limit: 600, windowSec: 60, onDown: "closed" })`. It uses its own counter, so real deliveries keep the same ceiling.

### [LOW] SEC-59: Wrong answer when one key hits two targets at once
- **Where:** `apps/api/src/payments/refunds.service.ts:127` (no P2002 catch, unlike `manual-payments.service.ts:67`); `common/db-errors.ts:229` for pay links.
- **Effect:** one request wins, the other gets 409 `unique_violation`. No second refund or link is made; only the code is wrong (checklist item 5).
- **Reproduced:** 5 of 6 concurrent refund pairs, and one pay-link pair.
- **Fix:** in `mapDatabaseError`, case 23505, answer 422 `idempotency_key_reused` for `payments_idempotency_key` and `refunds_idempotency_key` (also match the Prisma `target` that contains `idempotencyKey`).

### [INFO] SEC-60: Two error mappings (not vulnerabilities)
- **Database down:** `PrismaClientInitializationError` has no `code`, so `mapDatabaseError` returns null and the webhook answers 500, not the 503 of section 2.1. Stripe retries either way; nothing was written and the event applied on redelivery. Fix: map that error name to 503 `db_unavailable`.
- **Checkout URL outside `checkout.stripe.com`** (a Stripe custom domain): attach is refused with 22023 and the user gets 422 `invalid_request`. Fix: catch it in `pay-links.service.ts`, log an error, answer 503.

## Card only: adequate

- In SDK 23.4.0 (`Checkout/Sessions.d.ts`, `SessionCreateParams`), `allowed_payment_method_types` is "a filter on the dynamically computed set of eligible payment methods". Only a method that is both eligible **and** listed is offered. With `["card"]`, turning on another method in the dashboard cannot add it. It is no weaker than the old fixed list.
- If cards are off in the dashboard there is nothing to offer. I expect a refusal and our 503, but did not test it.
- The webhook does not look at the method. I sent a session marked `paypal`: unpaid changed nothing, then `async_payment_succeeded` for the exact amount credited it, recorded as CARD. That is acceptable: the money is real, and the amount, currency and session are still checked. Only the method label would be wrong.

## Checklist (section 14, API)

Paths are under `apps/api/src/`.

| # | Result | Evidence |
|---|---|---|
| 1 | holds, except SEC-58 | `setup-app.ts:35` is above the JSON parser at `:39`; limiter then raw at `payments/webhook-front-door.ts:40-43`; `@Public()` at `webhooks.controller.ts:39`. The global CORS setup still answers for configured origins; harmless on a signed route. |
| 2 | holds | `webhook-verify.ts:28-44`: Buffer, header, timestamp, then `constructEvent` with the same tolerance. Only the reason is logged (`webhooks.controller.ts:53`). |
| 3 | holds | `webhooks.controller.ts:56-62`, before any database call. |
| 4 | holds | `payment-event.service.ts:41-58`, no provider call inside. 23505 is handled in the database; 42501 gives 500 (`:63-67`). |
| 5 | holds, except SEC-59 | `request-hash.ts:25-28`, `:39-48`; `refunds.service.ts:110-112`; `manual-payments.service.ts:36-38`; `app_open_card_payment`. |
| 6 | holds, except SEC-56 | `stripe-payment-provider.ts:133-144`, key at `:66`; URLs from `config/env.ts:60-81`. |
| 7 | **fails on SEC-54** | Lock `refunds.service.ts:104-106`, check `:119`, compare-and-set `:87`, unknown gives 202 `:96`, Stripe key `stripe-payment-provider.ts:109`. |
| 8 | holds; the expired-link sweep is not built (disclosed) | No `runAsSystem` in `payments/`; `payment-sweeper.service.ts:56-63`, `:132`, `:161`. |
| 9 | holds | `@Roles` at `invoice-payments.controller.ts:39,71`, `payments.controller.ts:28,41,64`, `reconciliation.controller.ts:21,32,41`; `cityScope` at `reconciliation.service.ts:33-38`. |
| 10 | holds | `payment-provider.ts:73-75`, `stripe-payment-provider.ts:19-28`, `webhook-front-door.ts:45`. No body, signature, URL or email in the captured logs. |
| 11 | holds | Audit rows are written in the same transaction: `pay-links.service.ts:66`, `:165`; `refunds.service.ts:141`, `:169`; `manual-payments.service.ts:83`; `reconciliation.service.ts:151`. |
| 12 | mostly | 31 integration tests. Missing: SEC-54 to SEC-59, and database down. |

## What I attacked and what held

- **Refund race:** 6 concurrent half refunds: 2 accepted, 4 refused. The same key 5 times at once: one refund.
- **Pay-link race:** 6 concurrent requests: one payment. Links and cash at once: one link, cash refused.
- **Sweeper, two webhooks and a replay at once on one refund:** settled once, no anomaly.
- **Revoked access on the three `@NoTenantTransaction` routes:** deactivated ADMIN (pay link, cancel, refund), and a manager with the city removed or sessions revoked (pay link, cancel): all 401 `session_stale`.
- **Access lost while Stripe is being called:** the caller gets 401, the refund stays PENDING without its reference, and the webhook attaches and settles it.
- **`runWithoutContext`:** called only by `PaymentEventService` and `PaymentSweeper`; it refuses to run inside a request transaction.
- **Secrets:** no key-shaped literal in the diff. Boot accepts test-shaped keys only.
- **PR #107:** I read the migration and found no conflict with this API. Its `verify.ts` passes 226 of 226.

## How it was verified

- A copy of the branch in a scratch folder, with PR #107's `prisma/` on top, on throwaway `dispatchly-sec-pg` and `dispatchly-sec-redis`. Both are removed. The API logged in as `dispatchly_api`.
- `payments.int.test.ts` 31 of 31, `payments.test.ts` 57 of 57, plus my own attack tests (not committed). `pnpm audit --prod`: no known vulnerabilities.

## Not checked

- Real Stripe: nothing here ran against it. SEC-55's trigger, SEC-56 and the dashboard behaviour need a test account.
- The full API suite, typecheck and lint; I relied on the backend report for those.
- The BullMQ schedule running on Redis; I called the sweeper directly.
- The two parts that are not built: the "payment received" message and the expired-link sweep.
- `race-check.ts` from PR #107, and a line-by-line verdict on that PR.

---

## Re-check addendum, 2026-12-25 (PR #111 at `683535e`, fixes in `99f15e0`)

**Verdict: MERGE**, after PR #107 and PR #112. No Critical, High or Medium finding is open. The paths that could move money twice are closed. What remains is Low or Info; the SEC-59 rest is one line and worth adding to this PR.

| ID | Status | What I ran |
|---|---|---|
| SEC-54 | **fixed** | Timeout, then 403 on the retry: 202 and PENDING. A second refund above the balance: 422. After a sweep: one refund sent, one stored. |
| SEC-55 | **fixed** | Stripe refuses to expire (invalid request, and permission) with the session still open: 503, payment still PENDING, cash refused (409), and the later card payment credits the invoice. |
| SEC-56 | **fixed** | Real SDK 23.4.0 against a local server that refuses changed parameters: 503, then 201 after 1.2 s. |
| SEC-57 | **fixed** | Payments off: 503 and no refund row. A replay of a refund made while payments were on still answers 503 and stays PENDING, which is right. |
| SEC-58 | **fixed** | 650 requests on a variant: 600 x 400, then 429. All spellings share one counter. |
| SEC-59 | **partly fixed** | Refunds and manual payments: 422 in 6 of 6 races each. **Pay links: still 409 `unique_violation`** in 6 of 6. See below. |
| SEC-60 | **fixed** | Database unreachable: 503 twice, then the event applied on redelivery. A refused Checkout URL: 503. |

### [LOW] SEC-59, the rest: pay links are not covered
- **Where:** `apps/api/src/common/db-errors.ts:148` (`isIdempotencyKey`).
- **Why:** the pay link uses `$queryRaw`, so the error is P2010 with no `target` and no index name. Its text is `Key ("companyId", "createdById", "idempotencyKey")=(...) already exists.` Manual payments are covered by their own P2002 catch.
- **Effect:** wrong code only. One link is made, the other request is refused.
- **Fix (tested, 8 of 8 races gave 422):** add as the first line of `isIdempotencyKey`:
  `if (/Key \([^)]*"idempotencyKey"\)=/.test(messageOf(e))) return true;`

### [LOW] SEC-61 (new): the expired-link sweep can miss a paid session (CWE-754, A10:2025)
- **Where:** `apps/api/src/payments/stripe-payment-provider.ts:97-99` (`listRecentEvents`: newest 100 events, last 3 days, first page only); `payment-sweeper.service.ts:117` (oldest 200 links each run).
- **Scenario:** webhooks are lost in an outage. A customer paid, but over 100 newer `checkout.session.completed` events exist on the Stripe account (a link is swept only about 24 hours after it was made), or the event is over 3 days old. The sweep finds no event and leaves the payment PENDING, with only a count in the log. The next pay-link request closes it as `expired` and makes a new link, so the customer can pay twice. If 200 such links build up, they fill every run and newer links are never checked.
- **Reproduced:** with the event at position 101 the invoice stayed SENT and a new link was made (201). With 200 stuck rows, a payable link was not reached. The normal case works: a paid session with a lost webhook was credited.
- **Fix:** read every page and use Stripe's 30-day event history:
  `const since = Math.floor(Date.now() / 1000) - 30 * 24 * 3600;`
  `return (await this.stripe.events.list({ type, limit: 100, created: { gte: since } }).autoPagingToArray({ limit: 10_000 })) as unknown[];`
  Also log a warning with the payment id when a session is `complete` and no event is found. I have not run this fix.
- **Gate:** follow-up; it needs an outage first.

### [INFO] SEC-62 (new): the message catch-up can miss a late payment
- **Where:** `apps/api/src/payments/payment-message.ts:118`. It filters on `paidAt`, which is Stripe's event time. An event delivered more than 48 hours late while Redis is down never gets its message (reproduced). No money or security effect.
- **Fix:** filter on `p."updatedAt"` instead of `p."paidAt"`; the dedupe key already prevents a second message.

### What is new, and held
- **SYSTEM use:** the webhook request never becomes SYSTEM. Only the queue job and the catch-up do, one company at a time, and they only read the payment and insert into `messages`. This does not break the "never SYSTEM for payment events" rule.
- **Forged queue jobs:** another company's id with a real payment id wrote nothing; a malformed job was refused by the schema.
- **Once only:** the same event twice gave one message; five concurrent writes gave one row.
- **Personal data:** the job holds two ids; the row holds a masked recipient; the captured logs had no name, phone or secret. RLS lets only ADMIN and the city's manager read the row.
- **Fire and forget:** with a Redis that accepts connections but never answers, the webhook returned 200 in 36 ms.
- **`refund.create` catch:** it treats every P2002 as key reuse. That is correct today, because a new row has no other unique value.
- **PR #112 function:** no-context gate, clamped clock and limit, fixed `search_path`, execute granted to `dispatchly_app` only.

### How it was verified
- Scratch copy of `683535e` with the `prisma/` changes of #107 and #112, on throwaway containers (removed), API logged in as `dispatchly_api`.
- `payments.int.test.ts` 38 of 38; all API unit tests 611 of 611; typecheck clean; `openapi` 4 of 4; `verify.ts` 227 of 227.
- `security-rls` and `invoices` fail 4 tests with #107's migration and this branch's old test files, and pass (62 and 37) with the test files from #107. So #107 must merge first.

### Not checked
- Real Stripe, as before.
- The other integration files. Several use the default Redis address, which is a protected container.
- The repeatable schedule firing on its own; I called the sweep and catch-up directly.
- `race-check.ts`, and how a customer erasure treats the text of these messages.
