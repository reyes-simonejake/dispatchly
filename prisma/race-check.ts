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
 * Scene 1 detail. Without a lock, session 2 cannot see B (uncommitted) and the exclusion constraint skips B (it has an override): A and B both commit and
 * overlap with no reason on A. With the lock, session 2 waits, then sees B and fails with SQLSTATE 23P01.
 */
import { PrismaClient } from "@prisma/client";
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
    const [qrow] = (await sql(prisma, `SELECT id FROM quotes WHERE "companyId" = $1::uuid AND "cityId" = $2::uuid ORDER BY id LIMIT 1`, co!.id, city!.id)) as { id: string }[];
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
      await sql(tx, `INSERT INTO payments (id, "companyId", "cityId", "invoiceId", kind, status, method, "amountMinor", currency, "updatedAt") VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'PAYMENT', 'PENDING', 'CARD', 500, 'PHP', now())`, vPay(pk), co!.id, city!.id, vInv(k));
      await sleep(holdMs);
    }, { timeout: 20_000 }).then(() => "committed", (e: Error) => String(e.message).includes("this one is VOID") ? "refused (VOID invoice)" : "other: " + e.message.slice(0, 200));
    const carryPay = (k: number, pk: number, holdMs: number) => prisma.$transaction(async (tx) => {
      await asAdmin(tx);
      await sql(tx, `UPDATE payments SET "invoiceId" = $1::uuid WHERE id = $2::uuid`, vInv(k), vPay(pk));
      await sleep(holdMs);
    }, { timeout: 20_000 }).then(() => "committed", (e: Error) => String(e.message).includes("DRAFT invoice") ? "refused (not a DRAFT invoice)" : "other: " + e.message.slice(0, 200));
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
      await prisma.$executeRawUnsafe(`UPDATE invoices SET "quoteId" = $1::uuid WHERE id = ANY($2::uuid[])`, qrow!.id, [vInv(3), vInv(4)]);
      for (const pk of [3, 4]) await prisma.$executeRawUnsafe(`INSERT INTO payments (id, "companyId", "cityId", "quoteId", kind, status, method, "amountMinor", currency, "updatedAt") VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'DEPOSIT', 'PENDING', 'CARD', 500, 'PHP', now())`, vPay(pk), co!.id, city!.id, qrow!.id);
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
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
