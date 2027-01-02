/**
 * Phase 4c demo pay history, built ONLY through the database functions the API uses (the seed signs in as the admin), so every amount
 * is the database's own. Per city: earlier half months are approved and paid, the last ended one (16 to 31 May) is a draft to approve.
 * The first city carries the story: an adjustment that leaves a balance to bring forward, a refund deduction, and a subcontractor job
 * with no agreed amount. No PRNG: the bulk data above is untouched.
 *
 * Pay facts: every finished job here was moved to DONE by the seed with its crew, roles, rates and city managers already in place, so the
 * database recorded them then. Those are the facts true at that time; nothing is back-filled.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { createHash } from "node:crypto";

const DAY = 86_400_000;
/** The half month (1 to 15, or 16 to month end) holding a calendar date; the same rule as app_pay_run_build. */
function payPeriodFor(date: string): { periodStart: string; periodEnd: string } {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  const prefix = date.slice(0, 8);
  if (day <= 15) return { periodStart: `${prefix}01`, periodEnd: `${prefix}15` };
  return { periodStart: `${prefix}16`, periodEnd: `${prefix}${new Date(Date.UTC(year, month, 0)).getUTCDate()}` };
}
const md5uuid = (s: string) => createHash("md5").update(s).digest("hex").replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");

export async function seedPayroll(prisma: PrismaClient, companyId: string, adminId: string, cityIds: string[], anchor: number): Promise<void> {
  const asAdmin = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) =>
    prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT set_config('app.company_id', ${companyId}, true), set_config('app.user_id', ${adminId}, true),
                                  set_config('app.role', 'ADMIN', true), set_config('app.city_ids', ${cityIds.join(",")}, true)`;
        return fn(tx);
      },
      { timeout: 120_000, maxWait: 30_000 },
    );
  const build = (city: string, start: string) => asAdmin((tx) => tx.$queryRaw`SELECT app_pay_run_build(${city}::uuid, ${start}::date)::text AS r`);
  const statements = (city: string, start: string) =>
    prisma.$queryRaw<{ id: string; userId: string; netMinor: number; missing: number }[]>`
      SELECT s."id", s."userId", s."netMinor", s."missingAmountCount" AS missing FROM "pay_statements" s JOIN "pay_runs" r ON r."id" = s."payRunId"
       WHERE r."cityId" = ${city}::uuid AND r."periodStart" = ${start}::date ORDER BY s."userId"`;
  const adjust = (statement: string, amount: number, reason: string, key: string) =>
    asAdmin((tx) => tx.$queryRaw`SELECT app_pay_adjustment_add(${statement}::uuid, ${amount}::int, ${reason}, ${key}, ${createHash("sha256").update(key).digest("hex")})::text AS r`);

  // The half months (city time, Asia/Manila) from the first finished job to the last one that had ended at the anchor.
  const [first] = await prisma.$queryRaw<{ d: string }[]>`
    SELECT to_char(min("completedAt") AT TIME ZONE 'Asia/Manila', 'YYYY-MM-DD') AS d FROM "jobs" WHERE "status" IN ('DONE', 'PAID')`;
  const periods: { periodStart: string; periodEnd: string }[] = [];
  for (let p = payPeriodFor(first!.d); Date.parse(p.periodEnd) + DAY <= anchor; p = payPeriodFor(new Date(Date.parse(p.periodEnd) + DAY).toISOString().slice(0, 10))) periods.push(p);
  const draft = periods.at(-1)!, previous = periods.at(-2)!;
  const story = cityIds[0]!;

  // A STAFF member of the story city who earns in the draft period, so the balance they carry has a line to sit beside.
  const [carrier] = await prisma.$queryRaw<{ id: string }[]>`
    SELECT a."userId" AS id FROM "jobs" j
      JOIN "job_status_events" e ON e."jobId" = j."id" AND e."toStatus" = 'PAID'
      JOIN "job_assignments" a ON a."jobId" = j."id" JOIN "users" u ON u."id" = a."userId" AND u."role" = 'STAFF'
     WHERE j."cityId" = ${story}::uuid AND (e."at" AT TIME ZONE 'Asia/Manila')::date BETWEEN ${draft.periodStart}::date AND ${draft.periodEnd}::date
     ORDER BY a."userId" LIMIT 1`;
  if (!carrier) throw new Error("seed: payroll story needs a cleaner with a paid job in the draft period");

  for (const period of periods.slice(0, -1)) {
    for (const city of cityIds) {
      await build(city, period.periodStart);
      for (const s of await statements(city, period.periodStart)) {
        let net = s.netMinor;
        if (city === story && period === previous && s.userId === carrier.id) {
          const advance = -(net + 150_000);
          const month = new Date(previous.periodEnd).toLocaleString("en-US", { month: "long", timeZone: "UTC" });
          await adjust(s.id, advance, `Cash advance given in ${month}, taken from pay`, "seed-pay-advance-0001");
          net += advance;
        }
        await asAdmin((tx) => tx.$queryRaw`SELECT app_pay_statement_approve(${s.id}::uuid, ${net}::int)::text AS r`);
        // the story city's latest approved run is still waiting to be paid
        if (!(city === story && period === previous)) await asAdmin((tx) => tx.$queryRaw`SELECT app_pay_statement_mark_paid(${s.id}::uuid)::text AS r`);
      }
    }
  }

  // A customer is refunded half of a job whose commission was already paid: the next run deducts the matching share.
  const [paid] = await prisma.$queryRaw<{ paymentId: string; invoiceId: string; cityId: string; amount: number }[]>`
    SELECT p."id" AS "paymentId", i."id" AS "invoiceId", i."cityId", p."amountMinor" AS amount
      FROM "pay_lines" l JOIN "pay_statements" s ON s."id" = l."statementId" AND s."status" = 'PAID'
      JOIN "invoices" i ON i."jobId" = l."jobId" AND i."status" = 'PAID'
      JOIN "payments" p ON p."invoiceId" = i."id" AND p."status" = 'SUCCEEDED' AND p."method" = 'BANK_TRANSFER' AND p."refundedMinor" = 0
     WHERE l."cityId" = ${story}::uuid AND l."kind" = 'COMMISSION' AND p."amountMinor" = i."totalMinor"
     ORDER BY i."paidAt" DESC, i."id" LIMIT 1`;
  if (!paid) throw new Error("seed: payroll story needs a paid-out job to refund");
  const refund = Math.floor(paid.amount / 2);
  // Inside the draft period, whatever day of the month the anchor is.
  const refundedAt = new Date(Math.min(anchor - 6 * DAY, Date.parse(draft.periodEnd) - 5 * DAY + 9 * 3_600_000));
  await prisma.$transaction(async (tx) => {
    await tx.refund.create({
      data: { id: md5uuid("seed-pay-refund"), companyId, cityId: paid.cityId, paymentId: paid.paymentId, kind: "REFUND", status: "SUCCEEDED", amountMinor: refund, reason: "Part of the work was not done to standard", createdById: adminId, createdAt: refundedAt, succeededAt: refundedAt },
    });
    await tx.payment.update({ where: { id: paid.paymentId }, data: { refundedMinor: refund } });
    await tx.invoice.update({ where: { id: paid.invoiceId }, data: { paidMinor: paid.amount - refund, status: "PART_PAID", paidAt: null } });
  });

  // One subcontractor job of the draft period loses its agreed amount, and that subcontractor has no standard rate: the statement
  // cannot be approved until a manager enters one.
  const [sub] = await prisma.$queryRaw<{ assignmentId: string; userId: string }[]>`
    SELECT a."id" AS "assignmentId", a."userId" FROM "job_assignments" a
      JOIN "jobs" j ON j."id" = a."jobId" JOIN "users" u ON u."id" = a."userId" AND u."role" = 'SUBCONTRACTOR'
     WHERE j."status" IN ('DONE', 'PAID') AND (j."completedAt" AT TIME ZONE 'Asia/Manila')::date BETWEEN ${draft.periodStart}::date AND ${draft.periodEnd}::date
     ORDER BY (j."cityId" = ${story}::uuid) DESC, j."completedAt" DESC, a."id" LIMIT 1`;
  if (!sub) throw new Error("seed: payroll story needs a subcontractor job in the draft period");
  // (the rate is also removed from that job's pay facts: it was finished while they had none)
  await prisma.$executeRaw`UPDATE "job_pay_people" p SET "rateMinor" = NULL FROM "job_assignments" a
    WHERE a."id" = ${sub.assignmentId}::uuid AND p."jobId" = a."jobId" AND p."userId" = a."userId"`;
  await prisma.jobAssignment.update({ where: { id: sub.assignmentId }, data: { payoutMinor: null } });
  await prisma.user.update({ where: { id: sub.userId }, data: { rateMinor: null } });

  for (const city of cityIds) await build(city, draft.periodStart);
  const [other] = (await statements(story, draft.periodStart)).filter((s) => s.userId !== carrier.id && s.missing === 0);
  if (other) await adjust(other.id, 35_000, "Fare home after a late evening job", "seed-pay-fare-0001");

  await pinTimes(prisma, anchor);
}

/** The functions stamp the real clock: pin every time (and the audit ids) so a second seed gives the same rows. Owner only. */
async function pinTimes(prisma: PrismaClient, anchor: number): Promise<void> {
  await prisma.$executeRawUnsafe(`UPDATE "job_pay_facts" SET "capturedAt" = "firstDoneAt"`);
  const tables = ["pay_runs", "pay_statements", "pay_lines", "commission_earnings", "commission_rules", "audit_logs"];
  const statementTime = (col: string, days: number) =>
    `(SELECT (r."periodEnd" + ${days})::timestamp AT TIME ZONE 'UTC' + interval '2 hours' FROM "pay_runs" r WHERE r."id" = s."payRunId")`.concat(col);
  await prisma.$transaction(async (tx) => {
    for (const t of tables) await tx.$executeRawUnsafe(`ALTER TABLE "${t}" DISABLE TRIGGER USER`);
    await tx.$executeRawUnsafe(`UPDATE "commission_earnings" SET "createdAt" = "earnedAt"`);
    await tx.$executeRawUnsafe(`UPDATE "commission_rules" SET "usedAt" = $1 WHERE "usedAt" IS NOT NULL`, new Date(anchor - DAY));
    // the draft's run was calculated "today"; a history run the day after its period ended
    await tx.$executeRawUnsafe(`UPDATE "pay_runs" SET "createdAt" = least(("periodEnd" + 1)::timestamp AT TIME ZONE 'UTC', $1::timestamptz),
                                "calculatedAt" = least(("periodEnd" + 1)::timestamp AT TIME ZONE 'UTC', $1::timestamptz)`, new Date(anchor));
    await tx.$executeRawUnsafe(`UPDATE "pay_statements" s SET "createdAt" = (SELECT r."createdAt" FROM "pay_runs" r WHERE r."id" = s."payRunId"),
      "approvedAt" = CASE WHEN s."approvedAt" IS NOT NULL THEN ${statementTime("", 2)} END, "paidAt" = CASE WHEN s."paidAt" IS NOT NULL THEN ${statementTime("", 4)} END`);
    await tx.$executeRawUnsafe(`UPDATE "pay_lines" l SET "createdAt" = (SELECT s."createdAt" FROM "pay_statements" s WHERE s."id" = l."statementId")`);
    await tx.$executeRawUnsafe(`UPDATE "audit_logs" a SET
        "id" = md5('pay-audit:' || a."entity" || ':' || a."entityId" || ':' || a."action"::text || ':' || coalesce(a."after" ->> 'status', ''))::uuid,
        "createdAt" = coalesce(
          (SELECT r."createdAt" FROM "pay_runs" r WHERE a."entity" = 'pay_run' AND r."id"::text = a."entityId"),
          (SELECT CASE WHEN a."after" ->> 'status' = 'PAID' THEN s."paidAt" ELSE s."approvedAt" END FROM "pay_statements" s WHERE a."entity" = 'pay_statement' AND s."id"::text = a."entityId"),
          (SELECT l."createdAt" FROM "pay_lines" l WHERE a."entity" = 'pay_line' AND l."id"::text = a."entityId"),
          $1::timestamptz)  -- an empty run that was dropped again
      WHERE a."entity" IN ('pay_run', 'pay_statement', 'pay_line')`, new Date(anchor - DAY));
    for (const t of tables) await tx.$executeRawUnsafe(`ALTER TABLE "${t}" ENABLE TRIGGER USER`);
  }, { timeout: 60_000 });
  await prisma.$executeRawUnsafe(`UPDATE "pay_adjustment_keys" SET "createdAt" = $1`, new Date(anchor - DAY));
}
