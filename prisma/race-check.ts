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
 * Without a lock, session 2 cannot see B (uncommitted) and the exclusion constraint skips B (it has an override): A and B both commit and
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
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
