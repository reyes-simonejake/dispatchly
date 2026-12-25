# backend → devops
**Task:** Add the two new payment settings to `.env.example`, and to the platform's settings if payments are switched on.
**Why:** With the Stripe keys set and no `PAYMENT_RETURN_URL`, the API refuses to boot.
**Exact change needed:** under "Payments": `STRIPE_WEBHOOK_TOLERANCE_SECONDS=` (optional, default 300) and `PAYMENT_RETURN_URL=` (e.g. `http://localhost:5173/pay`). CI needs no Stripe values. Merge PR #107 before this API's PR.
**Acceptance:** a copy of `.env.example` boots with payments off.
