/**
 * Concurrency check for the double-booking guard (SEC-34). Needs a REAL PostgreSQL: PGlite runs one connection at a time, so it
 * cannot show a race (it would pass with or without the lock).
 *
 *   DATABASE_URL=<owner url of a migrated + seeded LOCAL throwaway database> pnpm --filter @dispatchly/db exec tsx race-check.ts
 *
 * Unlike verify.ts this COMMITS rows (two sessions cannot see each other's work otherwise) and leaves one audit row behind (audit_logs
 * is append-only), so run it on a throwaway database and reseed afterwards. It cleans its jobs, assignments and override up.
 *
 * Scene (one person P, city buffer b): job C is booked. Job B overlaps C and gets a manager override. Job A overlaps B but not C.
 *   session 1: assign P to B (attaches the override because C conflicts), then waits 1.5 s before committing
 *   session 2: 0.3 s later, assign P to A normally (no override)
 * Scene 2 (Phase 4a): six sessions insert an invoice for ONE company at once and each holds its transaction open for 0.3 s. The invoice number
 * comes from the company_counters row, whose lock serialises them: all six must get distinct, consecutive numbers. The throwaway invoices
 * are removed afterwards with the owner-only opt-in (SET LOCAL dispatchly.allow_legal_delete) and leave the counter advanced by six.
 *
 * Scene 3 (void guard, 20261219000100): void-vs-attach in both orders, each as two sessions of a CITY_MANAGER (void) and an ADMIN (payment).
 *   3a: session 1 inserts a PENDING payment on a SENT invoice and holds its transaction 1 s; session 2 starts the void 0.3 s later. The void must
 *       WAIT, then see the committed payment and be refused ('has a pending payment'). Without the guard it would not see the row and would commit.
 *   3b: session 1 voids and holds 1 s; session 2 inserts a PENDING payment 0.3 s later. The insert must WAIT, then be refused (VOID invoice).
 *   3c: same as 3a but the payment is a deposit carried by UPDATE (invoiceId NULL -> invoice, DRAFT invoice): the void waits and is refused.
 *   3d: same as 3b with the carry UPDATE: the carry waits and is refused.
 * Rows are committed; the invoices and payments are removed with the owner-only opt-in afterwards (the invoice counter advances).
 *
 * Scene 4 (payments, 20261219000200): every scene below is two or more sessions that COMMIT, on one real invoice.
 *   4a: the same webhook event delivered twice at once (Stripe retries): begin + apply in one transaction each. Exactly one applies, the other
 *       is a 'duplicate', the invoice is PAID once (paidMinor = total, one SUCCEEDED payment).
 *   4b: two ADMIN sessions each insert a 600 PENDING refund on a 1000 payment (refund vs refund): the second waits on the payment lock, then
 *       is refused ('exceeds the 400 left'); one refund row remains.
 *   4c: two sessions open a card link for the same invoice with different keys (link create vs link create): one CREATE, the other REUSE;
 *       exactly one open card payment and no unique violation. 4d: the same key from the same caller: CREATE then REPLAY.
 *   4e: an expired link is re-opened while its late completion webhook arrives: both orders are free of deadlock (invoice -> payment lock
 *       order everywhere) and the invoice is never credited more than once.
 * Rows are committed and removed with the owner-only opt-in afterwards (the invoice counter advances; payment_anomalies and webhook_events
 * rows made here stay, they are append-only records: reseed the throwaway database afterwards).
 *
 * Scene 5 (commission and pay runs, 20261226000100), on the seeded draft run of one city, signed in as the ADMIN:
 *   5a: two sessions build the same run at once: the second waits on the city lock; no line is doubled and every total stays.
 *   5b: two sessions approve the same statement at once: one succeeds, the other waits and is refused (PC007); one number, one set of lines.
 *   5c: a customer refund commits while an approval is open: the approval stands, and the next run deducts exactly the matching share.
 *   5d: a refund commits first: approving with the total seen before it is refused (PC006) and nothing is approved.
 *   5e/5f (SEC-72): a payout is set while the same person's job is being completed (5e) or paid (5f). The status change holds the
 *   person's booking lock first, as jobs_sync_assignments does, then touches the assignment row: neither side may deadlock.
 *   After each, no job has more on approved statements than its share. Rows stay (approved pay is a legal record): reseed afterwards.
 *
 * Scene 1 detail. Without a lock, session 2 cannot see B (uncommitted) and the exclusion constraint skips B (it has an override): A and B both commit and
 * overlap with no reason on A. With the lock, session 2 waits, then sees B and fails with SQLSTATE 23P01.
 */
import { PrismaClient } from "@prisma/client";
import { decidePaymentEvent, type PaymentEventTarget, type PaymentProviderEvent } from "@dispatchly/shared";
import { isLocalTarget } from "./db-reset.ts";

if (!isLocalTarget()) throw new Error("race-check commits rows: run it on a local throwaway database only");
const prisma = new PrismaClient();
type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];
const id = (n: number) => `00000000-0000-4000-8000-0000000d${String(n).padStart(4, "0")}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sql = (tx: Tx | PrismaClient, s: string, ...a: unknown[]) => tx.$queryRawUnsafe<Record<string, unknown>[]>(s, ...a);

async function main() {
  const [co] = (await sql(prisma, `SELECT id FROM companies ORDER BY id LIMIT 1`)) as { id: string }[];
  const [city] = (await sql(prisma, `SELECT id, "travelBufferMin" b FROM cities WHERE "companyId" = $1::uuid AND slug = 'santa-aurelia'`, co!.id)) as { id: string; b: number }[];
  const [mgr] = (await sql(prisma, `SELECT u.id FROM users u JOIN user_cities uc ON uc."userId" = u.id WHERE u.role = 'CITY_MANAGER' AND uc."cityId" = $1::uuid ORDER BY u.id LIMIT 1`, city!.id)) as { id: string }[];
  const [p] = (await sql(prisma, `SELECT u.id FROM users u JOIN user_cities uc ON uc."userId" = u.id WHERE u.role = 'STAFF' AND uc."cityId" = $1::uuid ORDER BY u.id LIMIT 1`, city!.id)) as { id: string }[];
  const [svc] = (await sql(prisma, `SELECT id FROM services WHERE "companyId" = $1::uuid ORDER BY id LIMIT 1`, co!.id)) as { id: string }[];
  const b = Number(city!.b);
  const t0 = Date.UTC(2031, 5, 1, 0, 0, 0);                     // far in the future: no seeded job is near it
  const at = (mins: number) => new Date(t0 + mins * 60_000).toISOString();
  const jobs = [
    { n: 1, start: 0, mins: 60 },                               // C: busy [0, 60 + b)
    { n: 2, start: 60, mins: 60 },                              // B: busy [60, 120 + b): overlaps C's buffer
    { n: 3, start: 60 + b, mins: 30 },                          // A: busy [60 + b, 90 + 2b): overlaps B, starts exactly when C's window ends
  ];
  const as = async (tx: Tx, role: string) => {
    await sql(tx, `SET LOCAL ROLE dispatchly_app`);
    await sql(tx, `SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true), set_config('app.role', $3, true), set_config('app.city_ids', $4, true)`, co!.id, mgr!.id, role, city!.id);
  };
  const assignSql = (job: string) => `INSERT INTO job_assignments (id, "companyId", "cityId", "jobId", "userId") VALUES (gen_random_uuid(), '${co!.id}', '${city!.id}', '${job}', '${p!.id}')`;
  const cleanup = async () => {
    await prisma.$executeRawUnsafe(`DELETE FROM jobs WHERE id = ANY($1::uuid[])`, jobs.map((j) => id(j.n)));
  };
  await cleanup();
  try {
    for (const j of jobs) {
      await prisma.$executeRawUnsafe(
        `INSERT INTO jobs (id, "companyId", "cityId", "serviceId", "customerId", "addressId", "scheduledStart", "scheduledEnd", "updatedAt")
         SELECT $1::uuid, a."companyId", a."cityId", $2::uuid, a."customerId", a.id, $3::timestamptz, $4::timestamptz, now() FROM addresses a WHERE a."cityId" = $5::uuid ORDER BY a.id LIMIT 1`,
        id(j.n), svc!.id, at(j.start), at(j.start + j.mins), city!.id);
    }
    await prisma.$executeRawUnsafe(assignSql(id(1)));                                       // C, as the owner
    await prisma.$transaction(async (tx) => {                                                // the manager's audited override for B
      await as(tx, "CITY_MANAGER");
      await sql(tx, `SELECT app_schedule_override($1::uuid, $2::uuid, $3::timestamptz, $4::timestamptz, 'race check: customer insisted')`, id(2), p!.id, at(60), at(120));
    });

    const outcome = (label: string) => (e: unknown) => `${label}: ${String((e as Error).message).includes("23P01") ? "refused (23P01)" : "other error: " + String((e as Error).message).slice(0, 160)}`;
    const s1 = prisma.$transaction(async (tx) => {
      await as(tx, "CITY_MANAGER");
      await sql(tx, assignSql(id(2)));                                                      // B, overridden
      await sleep(1500);                                                                    // hold the transaction open
    }, { timeout: 20_000 }).then(() => "session 1 (overridden B): committed", outcome("session 1 (overridden B)"));
    await sleep(300);
    const s2 = prisma.$transaction(async (tx) => {
      await as(tx, "CITY_MANAGER");
      await sql(tx, assignSql(id(3)));                                                      // A, normal
    }, { timeout: 20_000 }).then(() => "session 2 (normal A): committed", outcome("session 2 (normal A)"));
    const res = await Promise.all([s1, s2]);
    console.log(res.join("\n"));

    const [n] = (await sql(prisma, `SELECT count(*) n FROM job_assignments WHERE "userId" = $1::uuid AND "jobId" = ANY($2::uuid[]) AND active`, p!.id, jobs.map((j) => id(j.n)))) as { n: bigint }[];
    const [a3] = (await sql(prisma, `SELECT count(*) n FROM job_assignments WHERE "jobId" = $1::uuid`, id(3))) as { n: bigint }[];
    const ok = res[0]!.endsWith("committed") && res[1]!.includes("23P01") && Number(n!.n) === 2 && Number(a3!.n) === 0;
    console.log(ok ? "OK: the second booking was refused; only C and the overridden B remain, A was not booked" : `FAIL: live assignments=${n!.n} (want 2), assignments of A=${a3!.n} (want 0)`);
    process.exitCode = ok ? 0 : 1;

    // ───── scene 2: invoice numbers under concurrency ─────
    const [cust] = (await sql(prisma, `SELECT id FROM customers WHERE "cityId" = $1::uuid AND "deletedAt" IS NULL ORDER BY id LIMIT 1`, city!.id)) as { id: string }[];
    const invId = (k: number) => `00000000-0000-4000-8000-0000000e${String(k).padStart(4, "0")}`;
    const insertInvoice = (k: number) => prisma.$transaction(async (tx) => {
      await as(tx, "CITY_MANAGER");
      const [r] = (await sql(tx, `INSERT INTO invoices (id, "companyId", "cityId", "customerId", "subtotalMinor", "totalMinor", "taxMinor", "updatedAt")
        VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 0, 0, 0, now()) RETURNING number`, invId(k), co!.id, city!.id, cust!.id)) as { number: string }[];
      await sleep(300);
      return r!.number;
    }, { timeout: 30_000 });
    const numbers = await Promise.all([1, 2, 3, 4, 5, 6].map((k) => insertInvoice(k)));
    const nums = numbers.map((x) => Number(x.slice(4))).sort((x, y) => x - y);
    const distinct = new Set(numbers).size === numbers.length;
    const consecutive = nums.every((x, i) => i === 0 || x === nums[i - 1]! + 1);
    await prisma.$transaction(async (tx) => {
      await sql(tx, `SET LOCAL dispatchly.allow_legal_delete = 'on'`);
      await sql(tx, `DELETE FROM invoices WHERE id = ANY($1::uuid[])`, [1, 2, 3, 4, 5, 6].map(invId));
    });
    console.log(`invoice numbers from six concurrent sessions: ${numbers.sort().join(", ")}`);
    const ok2 = distinct && consecutive;
    console.log(ok2 ? "OK: six concurrent invoice inserts got six distinct, consecutive numbers" : "FAIL: invoice numbers collided or skipped");
    if (!ok2) process.exitCode = 1;

    // ───── scene 3: void vs attach, both orders ─────
    const asAdmin = async (tx: Tx) => { await as(tx, "ADMIN"); };
    const vInv = (k: number) => `00000000-0000-4000-8000-0000000f${String(k).padStart(4, "0")}`;
    const vPay = (k: number) => `00000000-0000-4000-8000-0000000a${String(k).padStart(4, "0")}`;
    const [qrow, qrow2] = (await sql(prisma, `SELECT id FROM quotes WHERE "companyId" = $1::uuid AND "cityId" = $2::uuid ORDER BY id LIMIT 2`, co!.id, city!.id)) as { id: string }[];   // two quotes: app_carry_deposits carries every deposit of ONE quote, and one invoice holds one open card payment
    const mkInvoice = async (k: number, status: "SENT" | "DRAFT") => {
      await prisma.$executeRawUnsafe(`INSERT INTO invoices (id, "companyId", "cityId", "customerId", "subtotalMinor", "totalMinor", "taxMinor", "updatedAt") VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 0, 0, 0, now())`, vInv(k), co!.id, city!.id, cust!.id);
      if (status === "SENT") await prisma.$executeRawUnsafe(`UPDATE invoices SET status = 'SENT', "issuedAt" = now(), "dueAt" = now() + interval '7 days' WHERE id = $1::uuid`, vInv(k));
    };
    const voidTx = (k: number, holdMs: number) => prisma.$transaction(async (tx) => {
      await as(tx, "CITY_MANAGER");
      await sql(tx, `UPDATE invoices SET status = 'VOID', "voidReason" = 'race check' WHERE id = $1::uuid`, vInv(k));
      await sleep(holdMs);
    }, { timeout: 20_000 }).then(() => "committed", (e: Error) => String(e.message).includes("has a pending payment") ? "refused (pending payment)" : "other: " + e.message.slice(0, 200));
    const insertPay = (k: number, pk: number, holdMs: number) => prisma.$transaction(async (tx) => {
      await asAdmin(tx);
      await sql(tx, `INSERT INTO payments (id, "companyId", "cityId", "invoiceId", kind, status, method, "amountMinor", currency, "updatedAt", "createdById") VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'PAYMENT', 'PENDING', 'BANK_TRANSFER', 500, 'PHP', now(), $5::uuid)`, vPay(pk), co!.id, city!.id, vInv(k), mgr!.id);   // SEC-51: the app role writes manual payments only, as itself
      await sleep(holdMs);
    }, { timeout: 20_000 }).then(() => "committed", (e: Error) => String(e.message).includes("this one is VOID") ? "refused (VOID invoice)" : "other: " + e.message.slice(0, 200));
    const carryPay = (k: number, pk: number, holdMs: number) => prisma.$transaction(async (tx) => {
      await asAdmin(tx);
      await sql(tx, `SELECT app_carry_deposits($1::uuid)`, vInv(k));   // SEC-51: a card deposit is only carried by the definer function, as the API does (pk is the deposit seeded for this invoice)
      await sleep(holdMs);
    }, { timeout: 20_000 }).then(() => "committed", (e: Error) => String(e.message).includes("deposits cannot be carried") ? "refused (not a DRAFT invoice)" : "other: " + e.message.slice(0, 200));
    const voidStatus = async (k: number) => ((await sql(prisma, `SELECT status::text s FROM invoices WHERE id = $1::uuid`, vInv(k)))[0] as { s: string }).s;
    const pendingOn = async (k: number) => Number(((await sql(prisma, `SELECT count(*) n FROM payments WHERE "invoiceId" = $1::uuid AND status = 'PENDING'`, vInv(k)))[0] as { n: bigint }).n);
    const cleanup3 = async () => prisma.$transaction(async (tx) => {
      await sql(tx, `SET LOCAL dispatchly.allow_legal_delete = 'on'`);
      await sql(tx, `DELETE FROM payments WHERE id = ANY($1::uuid[])`, [1, 2, 3, 4].map(vPay));
      await sql(tx, `DELETE FROM invoices WHERE id = ANY($1::uuid[])`, [1, 2, 3, 4].map(vInv));
    });
    await cleanup3();
    try {
      await mkInvoice(1, "SENT"); await mkInvoice(2, "SENT"); await mkInvoice(3, "DRAFT"); await mkInvoice(4, "DRAFT");
      // 3c / 3d need a deposit with no invoice yet (same quote and city as the invoice)
      await prisma.$executeRawUnsafe(`UPDATE invoices SET "quoteId" = $1::uuid WHERE id = $2::uuid`, qrow!.id, vInv(3));
      await prisma.$executeRawUnsafe(`UPDATE invoices SET "quoteId" = $1::uuid WHERE id = $2::uuid`, qrow2!.id, vInv(4));
      for (const pk of [3, 4]) await prisma.$executeRawUnsafe(`INSERT INTO payments (id, "companyId", "cityId", "quoteId", kind, status, method, "amountMinor", currency, "updatedAt") VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'DEPOSIT', 'PENDING', 'CARD', 500, 'PHP', now())`, vPay(pk), co!.id, city!.id, pk === 3 ? qrow!.id : qrow2!.id);
      const run = async (first: () => Promise<string>, second: () => Promise<string>) => { const a = first(); await sleep(300); const b = second(); return Promise.all([a, b]); };
      const [a1, a2] = await run(() => insertPay(1, 1, 1000), () => voidTx(1, 0));
      const [b1, b2] = await run(() => voidTx(2, 1000), () => insertPay(2, 2, 0));
      const [c1, c2] = await run(() => carryPay(3, 3, 1000), () => voidTx(3, 0));
      const [d1, d2] = await run(() => voidTx(4, 1000), () => carryPay(4, 4, 0));
      console.log(`3a payment inserted first (held 1 s), void second: payment ${a1}, void ${a2}; invoice ${await voidStatus(1)}, pending payments ${await pendingOn(1)}`);
      console.log(`3b void first (held 1 s), payment inserted second: void ${b1}, payment ${b2}; invoice ${await voidStatus(2)}, pending payments ${await pendingOn(2)}`);
      console.log(`3c deposit carried first (held 1 s), void second: carry ${c1}, void ${c2}; invoice ${await voidStatus(3)}, pending payments ${await pendingOn(3)}`);
      console.log(`3d void first (held 1 s), deposit carried second: void ${d1}, carry ${d2}; invoice ${await voidStatus(4)}, pending payments ${await pendingOn(4)}`);
      const ok3 = a1 === "committed" && a2 === "refused (pending payment)" && (await voidStatus(1)) === "SENT" && (await pendingOn(1)) === 1
        && b1 === "committed" && b2 === "refused (VOID invoice)" && (await voidStatus(2)) === "VOID" && (await pendingOn(2)) === 0
        && c1 === "committed" && c2 === "refused (pending payment)" && (await voidStatus(3)) === "DRAFT" && (await pendingOn(3)) === 1
        && d1 === "committed" && d2 === "refused (not a DRAFT invoice)" && (await voidStatus(4)) === "VOID" && (await pendingOn(4)) === 0;
      console.log(ok3 ? "OK: a void and a payment attaching at the same moment are serialised: never a VOID invoice with a PENDING payment attached after the check" : "FAIL: void vs attach race");
      if (!ok3) process.exitCode = 1;
    } finally { await cleanup3(); }

    // ───── scene 4: payments, concurrent webhook / refund / link ─────
    const pInv = (k: number) => `00000000-0000-4000-8000-00000010${String(k).padStart(4, "0")}`;
    const pLine = (k: number) => `00000000-0000-4000-8000-00000011${String(k).padStart(4, "0")}`;
    const pPay = (k: number) => `00000000-0000-4000-8000-00000012${String(k).padStart(4, "0")}`;
    const pRef = (k: number) => `00000000-0000-4000-8000-00000013${String(k).padStart(4, "0")}`;
    const mkReal = async (k: number) => {
      await prisma.$transaction(async (tx) => {                 // the invoice and its lines are checked together at COMMIT
        await sql(tx, `INSERT INTO invoices (id, "companyId", "cityId", "customerId", "subtotalMinor", "taxMinor", "totalMinor", "updatedAt") VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 1000, 120, 1120, now())`, pInv(k), co!.id, city!.id, cust!.id);
        await sql(tx, `INSERT INTO invoice_lines (id, "companyId", "cityId", "invoiceId", description, quantity, "unitPriceMinor", "lineTotalMinor", sort) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'Deep clean', 1, 1000, 1000, 0)`, pLine(k), co!.id, city!.id, pInv(k));
      });
      await prisma.$executeRawUnsafe(`UPDATE invoices SET status = 'SENT', "issuedAt" = now(), "dueAt" = now() + interval '7 days' WHERE id = $1::uuid`, pInv(k));
    };
    const cleanup4 = async () => prisma.$transaction(async (tx) => {
      await sql(tx, `SET LOCAL dispatchly.allow_legal_delete = 'on'`);
      const ks = [1, 2, 3, 4, 5, 6];
      await sql(tx, `DELETE FROM payment_anomalies WHERE "eventId" LIKE 'evt_race_%' OR "invoiceId" = ANY($1::uuid[])`, ks.map(pInv));
      await sql(tx, `DELETE FROM webhook_events WHERE "eventId" LIKE 'evt_race_%'`);
      await sql(tx, `DELETE FROM refunds WHERE "paymentId" IN (SELECT id FROM payments WHERE "invoiceId" = ANY($1::uuid[]))`, ks.map(pInv));
      await sql(tx, `UPDATE payments SET "refundedMinor" = 0 WHERE "invoiceId" = ANY($1::uuid[])`, ks.map(pInv)).catch(() => undefined);
      await sql(tx, `DELETE FROM payments WHERE "invoiceId" = ANY($1::uuid[])`, ks.map(pInv));
      await sql(tx, `DELETE FROM invoice_lines WHERE "invoiceId" = ANY($1::uuid[])`, ks.map(pInv));
      await sql(tx, `DELETE FROM invoices WHERE id = ANY($1::uuid[])`, ks.map(pInv));
    }).catch((e: Error) => { console.log("cleanup4: " + e.message.slice(0, 200)); });
    /** begin, the shared TypeScript decision on what begin found, then apply: the webhook as the API runs it. */
    const webhookTx = (evId: string, facts: Record<string, unknown>, _unused: unknown, holdMs: number) => prisma.$transaction(async (tx) => {
      await sql(tx, `SET LOCAL ROLE dispatchly_app`);
      const [b] = (await sql(tx, `SELECT app_payment_event_begin('stripe', $1, $2, $3::jsonb) r`, evId, "checkout.session.completed", JSON.stringify(facts))) as { r: Record<string, any> }[];
      if (b!.r.result !== "found") return b!.r.result;
      const { createdAt, ...rest } = facts as Record<string, any>;
      const target: PaymentEventTarget = { payment: { ...b!.r.payment, refunds: b!.r.refunds.map((x: Record<string, any>) => ({ kind: x.kind, status: x.status, amountMinor: x.amountMinor })) }, refund: null };
      const decision = decidePaymentEvent({ ...rest, occurredAt: new Date(createdAt) } as unknown as PaymentProviderEvent, target);
      await sleep(holdMs);
      const [a] = (await sql(tx, `SELECT app_payment_event_apply($1, $2::jsonb) r`, evId, JSON.stringify(decision))) as { r: { result: string; action: string } }[];
      return a!.r.result + ":" + a!.r.action;
    }, { timeout: 20_000 }).catch((e: Error) => "error: " + e.message.slice(0, 160));
    const openTx = (k: number, key: string, holdMs: number, attach: number | null) => prisma.$transaction(async (tx) => {
      await as(tx, "CITY_MANAGER");
      const [o] = (await sql(tx, `SELECT app_open_card_payment($1::uuid, $2, $3) r`, pInv(k), key, "a".repeat(63) + key.slice(-1))) as { r: { action: string; payment: { id: string } } }[];
      if (attach !== null && o!.r.action === "CREATE") await sql(tx, `SELECT app_attach_checkout_session($1::uuid, $2, $3, now() + interval '24 hours')`, o!.r.payment.id, `cs_race${attach}`, `https://checkout.stripe.com/c/pay/cs_race${attach}`);
      await sleep(holdMs);
      return o!.r.action;
    }, { timeout: 20_000 }).catch((e: Error) => "error: " + e.message.slice(0, 160));
    const count = async (q: string, ...a: unknown[]) => Number(((await sql(prisma, q, ...a))[0] as { n: bigint }).n);
    await cleanup4();
    try {
      // 4a: the same event twice at once
      await mkReal(1);
      const [o1] = (await prisma.$transaction(async (tx) => { await as(tx, "CITY_MANAGER");
        const r = await sql(tx, `SELECT app_open_card_payment($1::uuid, 'race-key-4a-1', $2) r`, pInv(1), "b".repeat(64)) as { r: { payment: { id: string } } }[];
        await sql(tx, `SELECT app_attach_checkout_session($1::uuid, 'cs_race1', 'https://checkout.stripe.com/c/pay/cs_race1', now() + interval '24 hours')`, r[0]!.r.payment.id); return r; })) as { r: { payment: { id: string } } }[];
      void o1;
      const facts = { kind: "CHECKOUT_PAID", sessionId: "cs_race1", intentId: "pi_race1", amountMinor: 1120, currency: "PHP", createdAt: "2026-12-19T01:00:00.000Z" };
      const decision = { action: "PAYMENT_SUCCEEDED", intentId: "pi_race1", paidAt: facts.createdAt, anomaly: null };
      const w1 = webhookTx("evt_race_4a", facts, decision, 800);
      await sleep(150);
      const w2 = webhookTx("evt_race_4a", facts, decision, 0);
      const [r1, r2] = await Promise.all([w1, w2]);
      const inv1 = (await sql(prisma, `SELECT status::text s, "paidMinor" p FROM invoices WHERE id = $1::uuid`, pInv(1)))[0] as { s: string; p: number };
      const okPays = await count(`SELECT count(*) n FROM payments WHERE "invoiceId" = $1::uuid AND status = 'SUCCEEDED'`, pInv(1));
      console.log(`4a the same event twice at once: first ${r1}, second ${r2}; invoice ${inv1.s} paid ${inv1.p}, SUCCEEDED payments ${okPays}`);
      const ok4a = r1 === "applied:PAYMENT_SUCCEEDED" && r2 === "duplicate" && inv1.s === "PAID" && Number(inv1.p) === 1120 && okPays === 1;
      console.log(ok4a ? "OK: a duplicate delivery waits, then is a no-op; the invoice is credited once" : "FAIL: duplicate webhook delivery");
      if (!ok4a) process.exitCode = 1;

      // 4b: refund vs refund on the SUCCEEDED payment of 4a (1120 received)
      const payId = ((await sql(prisma, `SELECT id FROM payments WHERE "invoiceId" = $1::uuid AND status = 'SUCCEEDED'`, pInv(1)))[0] as { id: string }).id;
      const refundTx = (k: number, holdMs: number) => prisma.$transaction(async (tx) => {
        await as(tx, "ADMIN");
        await sql(tx, `INSERT INTO refunds (id, "companyId", "cityId", "paymentId", kind, status, "amountMinor", reason, "createdById") VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'REFUND', 'PENDING', 700, 'race check', $5::uuid)`, pRef(k), co!.id, city!.id, payId, mgr!.id);
        await sleep(holdMs);
      }, { timeout: 20_000 }).then(() => "committed", (e: Error) => String(e.message).includes("exceeds the") ? "refused (exceeds)" : "other: " + e.message.slice(0, 160));
      const f1 = refundTx(1, 800); await sleep(150); const f2 = refundTx(2, 0);
      const [x1, x2] = await Promise.all([f1, f2]);
      const nRef = await count(`SELECT count(*) n FROM refunds WHERE "paymentId" = $1::uuid`, payId);
      console.log(`4b refund vs refund (700 each of 1120): first ${x1}, second ${x2}; refund rows ${nRef}`);
      const ok4b = x1 === "committed" && x2 === "refused (exceeds)" && nRef === 1;
      console.log(ok4b ? "OK: two refunds that together exceed the payment are serialised; the second is refused" : "FAIL: refund vs refund race");
      if (!ok4b) process.exitCode = 1;

      // 4c: link create vs link create, different keys; 4d: the same key
      await mkReal(2); await mkReal(3);
      const c1 = openTx(2, "race-key-4c-1", 800, 2); await sleep(150); const c2 = openTx(2, "race-key-4c-2", 0, null);
      const [y1, y2] = await Promise.all([c1, c2]);
      const open2 = await count(`SELECT count(*) n FROM payments WHERE "invoiceId" = $1::uuid AND status = 'PENDING' AND method = 'CARD'`, pInv(2));
      const all2 = await count(`SELECT count(*) n FROM payments WHERE "invoiceId" = $1::uuid`, pInv(2));
      console.log(`4c link create vs link create (two keys): first ${y1}, second ${y2}; open card payments ${open2}, rows ${all2}`);
      const ok4c = y1 === "CREATE" && y2 === "REUSE" && open2 === 1 && all2 === 1;
      console.log(ok4c ? "OK: two concurrent link creations make ONE payment; the second reuses it" : "FAIL: link create vs link create");
      if (!ok4c) process.exitCode = 1;
      const d1 = openTx(3, "race-key-4d-1", 800, 3); await sleep(150); const d2 = openTx(3, "race-key-4d-1", 0, null);
      const [z1, z2] = await Promise.all([d1, d2]);
      const all3 = await count(`SELECT count(*) n FROM payments WHERE "invoiceId" = $1::uuid`, pInv(3));
      console.log(`4d link create vs link create (same key): first ${z1}, second ${z2}; rows ${all3}`);
      const ok4d = z1 === "CREATE" && z2 === "REPLAY" && all3 === 1;
      console.log(ok4d ? "OK: the same key twice at once makes one payment; the second replays it" : "FAIL: same-key link create race");
      if (!ok4d) process.exitCode = 1;

      // 4e: re-open an expired link while its late completion arrives, both orders
      const lateCases: [number, string][] = [[4, "webhook first"], [5, "re-open first"]];
      const lateResults: string[] = [];
      let ok4e = true;
      for (const [k, label] of lateCases) {
        await mkReal(k);
        await prisma.$executeRawUnsafe(`INSERT INTO payments (id, "companyId", "cityId", "invoiceId", kind, status, method, "amountMinor", currency, "providerRef", "providerUrl", "providerExpiresAt", "updatedAt") VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'PAYMENT', 'PENDING', 'CARD', 1120, 'PHP', $5, $6, now() - interval '10 minutes', now())`,
          pPay(k), co!.id, city!.id, pInv(k), `cs_late${k}`, `https://checkout.stripe.com/c/pay/cs_late${k}`);
        const lf = { kind: "CHECKOUT_PAID", sessionId: `cs_late${k}`, intentId: `pi_late${k}`, amountMinor: 1120, currency: "PHP", createdAt: "2026-12-19T01:00:00.000Z" };
        const ld = { action: "PAYMENT_SUCCEEDED", intentId: `pi_late${k}`, paidAt: lf.createdAt, anomaly: null };
        let wr: string, or: string;
        if (k === 4) { const w = webhookTx(`evt_race_4e${k}`, lf, ld, 800); await sleep(150); const o = openTx(k, `race-key-4e-${k}`, 0, null); [wr, or] = await Promise.all([w, o]); }
        else { const o = openTx(k, `race-key-4e-${k}`, 800, null); await sleep(150); const w = webhookTx(`evt_race_4e${k}`, lf, ld, 0); [or, wr] = await Promise.all([o, w]); }
        const st = (await sql(prisma, `SELECT status::text s, "paidMinor" p FROM invoices WHERE id = $1::uuid`, pInv(k)))[0] as { s: string; p: number };
        const succeeded = await count(`SELECT count(*) n FROM payments WHERE "invoiceId" = $1::uuid AND status = 'SUCCEEDED'`, pInv(k));
        const deadlock = [wr, or].some((x) => /deadlock|40P01/.test(x));
        const noErr = ![wr, or].some((x) => x.startsWith("error") && !/is not payable|pending payment/.test(x));
        const kinds = ((await sql(prisma, `SELECT kind::text k FROM payment_anomalies WHERE "invoiceId" = $1::uuid ORDER BY kind`, pInv(k))) as { k: string }[]).map((r) => r.k).join(",") || "none";
        lateResults.push(`${label}: webhook ${wr}, re-open ${or.split("\n")[0]}...; invoice ${st.s} paid ${st.p}, SUCCEEDED ${succeeded}, anomalies ${kinds}`);
        ok4e = ok4e && !deadlock && noErr && Number(st.p) <= 1120 && succeeded <= 1;
      }
      for (const l of lateResults) console.log(`4e ${l}`);
      console.log(ok4e ? "OK: re-opening an expired link and its late completion never deadlock and never credit twice" : "FAIL: expired re-open vs late completion");
      if (!ok4e) process.exitCode = 1;
    } finally { await cleanup4(); }
    await payrollRaces(co!.id);
    await payoutLockRaces(co!.id);
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
}
async function payrollRaces(companyId: string) {
  const [admin] = (await sql(prisma, `SELECT id FROM users WHERE role = 'ADMIN' AND "companyId" = $1::uuid ORDER BY id LIMIT 1`, companyId)) as { id: string }[];
  const cities = ((await sql(prisma, `SELECT id FROM cities WHERE "companyId" = $1::uuid`, companyId)) as { id: string }[]).map((c) => c.id);
  const [run] = (await sql(prisma, `SELECT r.id, r."cityId" FROM pay_runs r JOIN cities c ON c.id = r."cityId" WHERE r.status = 'DRAFT' AND c.slug = 'port-marisol'`)) as { id: string; cityId: string }[];
  const signIn = async (tx: Tx) => {
    await sql(tx, `SET LOCAL ROLE dispatchly_app`);
    await sql(tx, `SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true), set_config('app.role', 'ADMIN', true), set_config('app.city_ids', $3, true)`, companyId, admin!.id, cities.join(","));
  };
  /** One session: run the statement as the admin, then keep the transaction open for `holdMs`. */
  const session = (query: string, holdMs = 0) => prisma.$transaction(async (tx) => {
    await signIn(tx);
    await sql(tx, query);
    if (holdMs) await sleep(holdMs);
  }, { timeout: 20_000 }).then(() => "committed", (e: Error) => /PC00\d/.exec(e.message)?.[0] ?? `error: ${e.message.slice(0, 160)}`);
  const pair = async (first: string, second: () => Promise<string>, holdMs = 800) => {
    const a = session(first, holdMs);
    await sleep(200);
    return Promise.all([a, second()]);
  };
  const buildSql = (start: string) => `SELECT app_pay_run_build('${run!.cityId}'::uuid, '${start}'::date)::text`;
  const shape = async () => JSON.stringify(await sql(prisma, `SELECT s."userId", s."netMinor", count(l.id)::int n, sum(l."amountMinor")::int t FROM pay_statements s JOIN pay_lines l ON l."statementId" = s.id WHERE s."payRunId" = $1::uuid GROUP BY s.id ORDER BY 1`, run!.id));
  const overpaid = async () => Number(((await sql(prisma, `SELECT count(*) n FROM commission_earnings e WHERE (SELECT sum(l."amountMinor") FROM pay_lines l JOIN pay_statements s ON s.id = l."statementId" AND s.status <> 'DRAFT' WHERE l."jobId" = e."jobId" AND l."userId" = e."userId") NOT BETWEEN 0 AND e."shareMinor"`))[0] as { n: bigint }).n);
  const report = (ok: boolean, good: string, bad: string) => { console.log(ok ? `OK: ${good}` : `FAIL: ${bad}`); if (!ok) process.exitCode = 1; };

  const before = await shape();
  const b = await pair(buildSql("2026-05-16"), () => session(buildSql("2026-05-16")));
  const after = await shape();
  console.log(`5a build vs build: ${b.join(", ")}`);
  report(b.every((x) => x === "committed") && after === before, "two builds at once leave one line per job", "a concurrent build changed the run");

  /** Draft statements with a commission line whose invoice still has its single payment untouched. */
  const targets = (await sql(prisma, `SELECT DISTINCT ON (s.id) s.id, s."netMinor" net, s."userId", l."jobId", i.id "invoiceId", p.id "paymentId", p."amountMinor" amount
      FROM pay_statements s JOIN pay_lines l ON l."statementId" = s.id AND l.kind = 'COMMISSION'
      JOIN invoices i ON i."jobId" = l."jobId" AND i.status = 'PAID' JOIN payments p ON p."invoiceId" = i.id AND p.status = 'SUCCEEDED' AND p."refundedMinor" = 0 AND p."amountMinor" = i."totalMinor"
     WHERE s."payRunId" = $1::uuid ORDER BY s.id, l."jobId"`, run!.id)) as { id: string; net: number; userId: string; jobId: string; invoiceId: string; paymentId: string; amount: number }[];
  const own = targets.filter((t, i) => targets.findIndex((x) => x.invoiceId === t.invoiceId) === i);  // crew mates share an invoice
  if (own.length < 3) throw new Error("payroll race: the seed needs three draft statements with their own paid job");
  const [one, two, three] = own as [typeof targets[number], typeof targets[number], typeof targets[number]];
  const approveSql = (t: { id: string; net: number }) => `SELECT app_pay_statement_approve('${t.id}'::uuid, ${t.net})::text`;

  const c = await pair(approveSql(one), () => session(approveSql(one)));
  const [num] = (await sql(prisma, `SELECT count(*)::int n FROM audit_logs WHERE entity = 'pay_statement' AND "entityId" = $1`, one.id)) as { n: number }[];
  console.log(`5b approve vs approve: ${c.join(", ")}; approvals recorded ${num!.n}`);
  report(c[0] === "committed" && c[1] === "PC007" && num!.n === 1 && (await overpaid()) === 0, "the second approval waits and is refused", "approve vs approve");

  const refundHalf = (t: typeof one) => prisma.$transaction(async (tx) => {
    await sql(tx, `INSERT INTO refunds (id, "companyId", "cityId", "paymentId", status, "amountMinor", reason, "succeededAt") SELECT gen_random_uuid(), "companyId", "cityId", id, 'SUCCEEDED', ${Math.floor(t.amount / 2)}, 'race check', now() FROM payments WHERE id = $1::uuid`, t.paymentId);
    await sql(tx, `UPDATE payments SET "refundedMinor" = ${Math.floor(t.amount / 2)} WHERE id = $1::uuid`, t.paymentId);
    await sql(tx, `SELECT pay_recompute_invoice($1::uuid, $2::uuid)::text`, t.invoiceId, companyId);
  }, { timeout: 20_000 }).then(() => "committed", (e: Error) => `error: ${e.message.slice(0, 160)}`);

  const d = await pair(approveSql(two), () => refundHalf(two), 800);
  // approve whatever is left of the run, then the next period must take the refunded share back, once
  for (const s of (await sql(prisma, `SELECT id, "netMinor" net FROM pay_statements WHERE "payRunId" = $1::uuid AND status = 'DRAFT' AND id <> $2::uuid AND "missingAmountCount" = 0`, run!.id, three.id)) as { id: string; net: number }[]) {
    await session(buildSql("2026-05-16"));
    const [now] = (await sql(prisma, `SELECT "netMinor" net FROM pay_statements WHERE id = $1::uuid`, s.id)) as { net: number }[];
    if (now) await session(approveSql({ id: s.id, net: now.net }));
  }
  const e5 = await (async () => {
    const seen = three.net;
    const r = await refundHalf(three);
    const a = await session(approveSql({ id: three.id, net: seen }));
    const [s] = (await sql(prisma, `SELECT status::text s FROM pay_statements WHERE id = $1::uuid`, three.id)) as { s: string }[];
    return { r, a, status: s!.s };
  })();
  console.log(`5d refund then approve: refund ${e5.r}, approve ${e5.a}, statement ${e5.status}`);
  report(e5.r === "committed" && e5.a === "PC006" && e5.status === "DRAFT", "a stale total is refused", "approve after a refund");
  const [fresh] = (await sql(prisma, `SELECT id FROM pay_statements WHERE id = $1::uuid`, three.id)) as { id: string }[];
  if (fresh) {
    await session(buildSql("2026-05-16"));
    const [now] = (await sql(prisma, `SELECT "netMinor" net FROM pay_statements WHERE id = $1::uuid`, three.id)) as { net: number }[];
    await session(approveSql({ id: three.id, net: now!.net }));
  }
  const nextBuild = await session(buildSql("2026-06-01"));
  const [ded] = (await sql(prisma, `SELECT count(*)::int n, coalesce(sum(l."amountMinor"), 0)::int t,
        (SELECT pay_due_minor(e."shareMinor", i."totalMinor", i."paidMinor") - e."shareMinor" FROM commission_earnings e JOIN invoices i ON i."jobId" = e."jobId" AND i.status <> 'VOID' WHERE e."jobId" = $1::uuid AND e."userId" = $2::uuid) want
      FROM pay_lines l WHERE l."jobId" = $1::uuid AND l."userId" = $2::uuid AND l.kind = 'REFUND_DEDUCTION'`, two.jobId, two.userId)) as { n: number; t: number; want: number }[];
  console.log(`5c refund during approval: approve ${d[0]}, refund ${d[1]}; next build ${nextBuild}, deductions ${ded!.n} of ${ded!.t} (want ${ded!.want})`);
  report(d[0] === "committed" && d[1] === "committed" && nextBuild === "committed" && ded!.n === 1 && ded!.t === ded!.want && (await overpaid()) === 0, "the refund is deducted once on the next run", "refund during approval");
}

async function payoutLockRaces(companyId: string) {
  const [admin] = (await sql(prisma, `SELECT id FROM users WHERE role = 'ADMIN' AND "companyId" = $1::uuid ORDER BY id LIMIT 1`, companyId)) as { id: string }[];
  const cities = ((await sql(prisma, `SELECT id FROM cities WHERE "companyId" = $1::uuid`, companyId)) as { id: string }[]).map((c) => c.id);
  const signIn = async (tx: Tx) => {
    await sql(tx, `SET LOCAL ROLE dispatchly_app`);
    await sql(tx, `SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true), set_config('app.role', 'ADMIN', true), set_config('app.city_ids', $3, true)`, companyId, admin!.id, cities.join(","));
  };
  const done = (p: Promise<unknown>) => p.then(() => "committed", (e: Error) => /40P01|deadlock/.test(e.message) ? "deadlock" : `error: ${e.message.replace(/\s+/g, " ").slice(-200)}`);
  /** A finished (DONE) job of a subcontractor whose amount is not on an approved statement. */
  const [a] = (await sql(prisma, `SELECT a."jobId", a."userId", j."companyId" FROM job_assignments a JOIN users u ON u.id = a."userId" AND u.role = 'SUBCONTRACTOR' JOIN jobs j ON j.id = a."jobId"
      JOIN invoices i ON i."jobId" = j.id AND i.status IN ('DRAFT', 'SENT')
      WHERE j.status = 'DONE' AND j."deletedAt" IS NULL AND NOT EXISTS (SELECT 1 FROM pay_lines l JOIN pay_statements s ON s.id = l."statementId" AND s.status <> 'DRAFT' WHERE l."jobId" = j.id AND l."userId" = u.id)
      ORDER BY a."jobId", a."userId" LIMIT 1`)) as { jobId: string; userId: string }[];
  if (!a) throw new Error("payout race: the seed needs an unapproved finished subcontractor job");
  const lockPerson = `SELECT pg_advisory_xact_lock(hashtextextended('job_assignments:' || $1::text, 0))::text`;
  const run = async (name: string, statusChange: (tx: Tx) => Promise<void>) => {
    const change = prisma.$transaction(async (tx) => {
      await signIn(tx);
      await sql(tx, lockPerson, a.userId);
      await sleep(600);
      await statusChange(tx);
    }, { timeout: 20_000 });
    await sleep(200);
    const set = prisma.$transaction(async (tx) => { await signIn(tx); await sql(tx, `SELECT app_job_payout_set('${a.jobId}'::uuid, '${a.userId}'::uuid, 12345)::text`); }, { timeout: 20_000 });
    const got = await Promise.all([done(change), done(set)]);
    const ok = got.every((x) => x === "committed");
    console.log(`${name}: ${got.join(", ")}`);
    console.log(ok ? `OK: ${name} does not deadlock` : `FAIL: ${name}`);
    if (!ok) process.exitCode = 1;
  };
  // 5e: a manager reopens and completes the job again (the completion)
  await run("5e payout set vs completion", async (tx) => {
    await sql(tx, `UPDATE jobs SET status = 'IN_PROGRESS' WHERE id = '${a.jobId}'`);
    await sql(tx, `UPDATE jobs SET status = 'DONE' WHERE id = '${a.jobId}'`);
  });
  // 5f: the job's payment arrives and moves it to PAID
  await run("5f payout set vs payment", async (tx) => {
    const [i] = (await sql(tx, `SELECT id, "cityId", "totalMinor", "paidMinor", status::text FROM invoices WHERE "jobId" = '${a.jobId}' AND status <> 'VOID'`)) as { id: string; cityId: string; totalMinor: number; paidMinor: number; status: string }[];
    if (!i) throw new Error("payout race: that job has no invoice");
    if (i.status === "DRAFT") await sql(tx, `UPDATE invoices SET status = 'SENT', "issuedAt" = now(), "dueAt" = now() WHERE id = '${i.id}'`);
    await sql(tx, `INSERT INTO payments (id, "companyId", "cityId", "invoiceId", status, method, "amountMinor", "paidAt", "createdById", "updatedAt") VALUES (gen_random_uuid(), '${companyId}', '${i.cityId}', '${i.id}', 'SUCCEEDED', 'BANK_TRANSFER', ${i.totalMinor - i.paidMinor}, now(), '${admin!.id}', now())`);
    await sql(tx, `UPDATE invoices SET status = 'PAID', "paidMinor" = "totalMinor", "paidAt" = now() WHERE id = '${i.id}'`);
    await sql(tx, `UPDATE jobs SET status = 'PAID', "updatedAt" = now() WHERE id = '${a.jobId}'`);
  });
}

main().catch((e) => { console.error(e); process.exit(1); });
