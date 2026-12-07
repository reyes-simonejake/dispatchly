/**
 * Database checks for the migrations + seed (RLS, constraints, triggers, lookup functions, seed arithmetic).
 *
 *   DATABASE_URL=<owner url of a migrated + seeded LOCAL/dev database> pnpm --filter @dispatchly/db verify
 *
 * Every mutation runs inside a transaction that is rolled back, so the seed data is left untouched.
 * The owner connection switches to the app role with SET LOCAL ROLE (what the API does) to exercise RLS.
 * Exits non-zero when any check fails.
 */
import { createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { computeTotals, VAT_RATE_BPS } from "@dispatchly/shared";
import { isLocalTarget } from "./db-reset.ts";

const prisma = new PrismaClient();
type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];

let passed = 0;
const failures: string[] = [];
async function check(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  ok   ${name}`);
  } catch (e) {
    failures.push(name);
    console.log(`  FAIL ${name}\n       ${e instanceof Error ? e.message : String(e)}`);
  }
}
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

class Rollback extends Error {}
/** Runs fn in a transaction and always rolls it back. */
async function rolledBack(fn: (tx: Tx) => Promise<void>) {
  try {
    await prisma.$transaction(
      async (tx) => {
        await fn(tx);
        throw new Rollback();
      },
      { timeout: 120_000, maxWait: 30_000 },
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}
const q = <T>(tx: Tx, sql: string, ...args: unknown[]) => tx.$queryRawUnsafe<T[]>(sql, ...args);
const exec = (tx: Tx, sql: string, ...args: unknown[]) => tx.$executeRawUnsafe(sql, ...args);

/** Statement must fail with the given SQLSTATE (or message fragment); uses a savepoint so the tx survives. */
async function expectFail(tx: Tx, label: string, sql: string, expect: string, ...args: unknown[]) {
  await exec(tx, "SAVEPOINT sp");
  let err: unknown;
  try {
    await q(tx, sql, ...args);
  } catch (e) {
    err = e;
  }
  await exec(tx, "ROLLBACK TO SAVEPOINT sp");
  assert(err, `${label}: expected failure ${expect} but the statement succeeded`);
  const text = `${(err as { meta?: { code?: string } }).meta?.code ?? ""} ${(err as Error).message}`;
  assert(text.includes(expect), `${label}: expected ${expect}, got: ${text.slice(0, 240)}`);
}

async function as(tx: Tx, role: string, ctx: { companyId?: string; userId?: string; cityIds?: string[] } = {}) {
  await exec(tx, "SET LOCAL ROLE dispatchly_app");
  await q(
    tx,
    `SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true),
            set_config('app.role', $3, true), set_config('app.city_ids', $4, true)`,
    ctx.companyId ?? "", ctx.userId ?? "", role, (ctx.cityIds ?? []).join(","),
  );
}

async function main() {
  const [co] = await prisma.$queryRawUnsafe<{ id: string; slug: string; widgetKey: string; defaultCityId: string }[]>(
    `SELECT id, slug, "widgetKey", "defaultCityId" FROM companies LIMIT 1`,
  );
  assert(co, "database is not seeded (no company); run `pnpm --filter @dispatchly/db seed` first");
  const cities = await prisma.$queryRawUnsafe<{ id: string; slug: string }[]>(`SELECT id, slug FROM cities ORDER BY slug`);
  const [cityA, cityB] = [cities[0]!, cities[1]!];
  const userIn = async (role: string, cityId: string) =>
    (
      await prisma.$queryRawUnsafe<{ id: string }[]>(
        `SELECT u.id FROM users u JOIN user_cities uc ON uc."userId" = u.id WHERE u.role = $1::"Role" AND uc."cityId" = $2::uuid ORDER BY u.id LIMIT 1`,
        role, cityId,
      )
    )[0]!.id;
  const mgrA = await userIn("CITY_MANAGER", cityA.id);
  const mgrB = await userIn("CITY_MANAGER", cityB.id);
  const sub = await userIn("SUBCONTRACTOR", (await prisma.$queryRawUnsafe<{ cityId: string }[]>(`SELECT "cityId" FROM user_cities WHERE "userId" IN (SELECT id FROM users WHERE role = 'SUBCONTRACTOR') LIMIT 1`))[0]!.cityId);
  const [leadA] = await prisma.$queryRawUnsafe<{ id: string }[]>(`SELECT id FROM leads WHERE "cityId" = $1::uuid LIMIT 1`, cityA.id);
  const [leadB] = await prisma.$queryRawUnsafe<{ id: string }[]>(`SELECT id FROM leads WHERE "cityId" = $1::uuid LIMIT 1`, cityB.id);
  const [custA] = await prisma.$queryRawUnsafe<{ id: string }[]>(`SELECT id FROM customers WHERE "cityId" = $1::uuid LIMIT 1`, cityA.id);
  const mA = { companyId: co.id, userId: mgrA, cityIds: [cityA.id] };

  console.log("\nlogin role");
  await check("dispatchly_api: LOGIN, NOINHERIT, no superuser/bypassrls, member of dispatchly_app", async () => {
    const [r] = await prisma.$queryRawUnsafe<Record<string, boolean>[]>(
      `SELECT rolcanlogin, rolinherit, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole,
              pg_has_role('dispatchly_api', 'dispatchly_app', 'MEMBER') AS member FROM pg_roles WHERE rolname = 'dispatchly_api'`,
    );
    assert(r, "role dispatchly_api does not exist");
    assert(r.rolcanlogin && !r.rolinherit && !r.rolsuper && !r.rolbypassrls && !r.rolcreatedb && !r.rolcreaterole && r.member, JSON.stringify(r));
  });
  await check("dispatchly_api has no table rights until it switches role (fails closed)", async () => {
    await rolledBack(async (tx) => {
      await exec(tx, "SET LOCAL ROLE dispatchly_api");
      await expectFail(tx, "select as dispatchly_api", `SELECT count(*) FROM companies`, "permission denied");
      await exec(tx, "SET LOCAL ROLE NONE");
      await exec(tx, "SET LOCAL ROLE dispatchly_api");
      await exec(tx, "SET LOCAL ROLE dispatchly_app"); // allowed: it is a member
      await q(tx, `SELECT count(*) FROM companies`);
    });
  });

  console.log("\nPHP defaults");
  await check("every seeded company/quote/invoice is PHP; cities are Asia/Manila", async () => {
    const [r] = await prisma.$queryRawUnsafe<{ bad: bigint }[]>(
      `SELECT (SELECT count(*) FROM companies WHERE currency <> 'PHP') + (SELECT count(*) FROM quotes WHERE currency <> 'PHP')
            + (SELECT count(*) FROM invoices WHERE currency <> 'PHP') + (SELECT count(*) FROM cities WHERE timezone <> 'Asia/Manila') AS bad`,
    );
    assert(Number(r!.bad) === 0, `${r!.bad} rows are not PHP / Asia/Manila`);
  });
  await check("column defaults are PHP and Asia/Manila", async () => {
    const rows = await prisma.$queryRawUnsafe<{ table_name: string; column_name: string; column_default: string }[]>(
      `SELECT table_name, column_name, column_default FROM information_schema.columns
       WHERE (table_name IN ('companies','quotes','invoices') AND column_name = 'currency') OR (table_name = 'cities' AND column_name = 'timezone')`,
    );
    assert(rows.length === 4, `expected 4 columns, got ${rows.length}`);
    for (const r of rows) assert(/'PHP'|'Asia\/Manila'/.test(r.column_default), `${r.table_name}.${r.column_name} default ${r.column_default}`);
  });
  await check("CHECK rejects a non-PHP currency on companies, quotes and invoices", async () => {
    await rolledBack(async (tx) => {
      await expectFail(tx, "company", `UPDATE companies SET currency = 'GBP'`, "companies_currency_php");
      await expectFail(tx, "quote", `UPDATE quotes SET currency = 'USD' WHERE id = (SELECT id FROM quotes LIMIT 1)`, "quotes_currency_php");
      await expectFail(tx, "invoice", `UPDATE invoices SET currency = 'EUR' WHERE id = (SELECT id FROM invoices LIMIT 1)`, "invoices_currency_php");
    });
  });

  console.log("\nseed arithmetic (matches computeTotals at 12% VAT)");
  await check("quotes: stored totals equal computeTotals(lines, discount)", async () => {
    const rows = await prisma.$queryRawUnsafe<{ id: string; lines: { qty: number; unitPriceMinor: number; totalMinor: number }[]; subtotalMinor: number; discountMinor: number; taxMinor: number; totalMinor: number }[]>(
      `SELECT id, lines, "subtotalMinor", "discountMinor", "taxMinor", "totalMinor" FROM quotes`,
    );
    assert(rows.length > 0, "no quotes seeded");
    for (const r of rows) {
      const t = computeTotals({ lines: r.lines.map((l) => ({ quantity: l.qty, unitPriceMinor: l.unitPriceMinor })), discountMinor: r.discountMinor, vatRateBps: VAT_RATE_BPS });
      assert(t.subtotalMinor === r.subtotalMinor && t.taxMinor === r.taxMinor && t.totalMinor === r.totalMinor, `quote ${r.id} differs from computeTotals`);
    }
  });
  await check("invoices: stored totals equal computeTotals(lines, discount)", async () => {
    const rows = await prisma.$queryRawUnsafe<{ id: string; subtotalMinor: number; discountMinor: number; taxMinor: number; totalMinor: number; lines: { q: number; u: number }[] }[]>(
      `SELECT i.id, i."subtotalMinor", i."discountMinor", i."taxMinor", i."totalMinor",
              coalesce(json_agg(json_build_object('q', l.quantity, 'u', l."unitPriceMinor")) FILTER (WHERE l.id IS NOT NULL), '[]') AS lines
       FROM invoices i LEFT JOIN invoice_lines l ON l."invoiceId" = i.id GROUP BY i.id`,
    );
    assert(rows.length > 0, "no invoices seeded");
    for (const r of rows) {
      const t = computeTotals({ lines: r.lines.map((l) => ({ quantity: l.q, unitPriceMinor: l.u })), discountMinor: r.discountMinor, vatRateBps: VAT_RATE_BPS });
      assert(t.subtotalMinor === r.subtotalMinor && t.taxMinor === r.taxMinor && t.totalMinor === r.totalMinor, `invoice ${r.id} differs from computeTotals`);
    }
  });
  await check("base prices sit inside the demo bands (centavos)", async () => {
    const bands: Record<string, [number, number]> = {
      "regular-clean": [1200, 2500], "deep-clean": [3500, 7000], "end-of-tenancy": [6000, 12000],
      "office-clean": [4000, 15000], "carpet-care": [1800, 4500], "window-clean": [1000, 3000],
    };
    const rows = await prisma.$queryRawUnsafe<{ slug: string; lo: number; hi: number }[]>(
      `SELECT s.slug, min(p."unitPriceMinor") lo, max(p."unitPriceMinor") hi FROM price_items p JOIN services s ON s.id = p."serviceId" WHERE p.kind = 'BASE' GROUP BY s.slug`,
    );
    assert(rows.length === Object.keys(bands).length, "unexpected service set");
    for (const r of rows) {
      const [lo, hi] = bands[r.slug] ?? [0, 0];
      assert(r.lo >= lo * 100 && r.hi <= hi * 100, `${r.slug}: ${r.lo / 100}-${r.hi / 100} outside ${lo}-${hi}`);
    }
  });
  await check("phones are +63 and staff working hours are set", async () => {
    const [r] = await prisma.$queryRawUnsafe<{ bad: bigint; nohours: bigint }[]>(
      `SELECT (SELECT count(*) FROM users WHERE phone !~ '^\\+63 ') + (SELECT count(*) FROM customers WHERE phone !~ '^\\+63 ') AS bad,
              (SELECT count(*) FROM users WHERE "workingHours" IS NULL) AS nohours`,
    );
    assert(Number(r!.bad) === 0 && Number(r!.nohours) === 0, JSON.stringify(r, (_, v) => (typeof v === "bigint" ? Number(v) : v)));
  });

  console.log("\ncompany lookup before a session");
  await check("app_company_by_slug / app_company_by_widget_key return only the id, with no session context", async () => {
    await rolledBack(async (tx) => {
      await as(tx, "STAFF"); // no company_id: companies table itself shows zero rows
      const [none] = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM companies`);
      assert(Number(none!.n) === 0, "companies should be invisible without a session");
      const [a] = await q<{ app_company_by_slug: string | null }>(tx, `SELECT app_company_by_slug($1)`, co.slug);
      assert(a!.app_company_by_slug === co.id, "slug lookup failed");
      const [b] = await q<{ app_company_by_slug: string | null }>(tx, `SELECT app_company_by_slug($1)`, co.slug.toUpperCase());
      assert(b!.app_company_by_slug === co.id, "slug lookup should be case-insensitive");
      const [c] = await q<{ app_company_by_widget_key: string | null }>(tx, `SELECT app_company_by_widget_key($1)`, co.widgetKey);
      assert(c!.app_company_by_widget_key === co.id, "widget lookup failed");
      const [d] = await q<{ x: string | null; y: string | null; z: string | null }>(
        tx, `SELECT app_company_by_slug('nope') x, app_company_by_widget_key('wk_nope') y, app_company_by_widget_key(NULL) z`);
      assert(d!.x === null && d!.y === null && d!.z === null, "unknown or NULL keys must resolve to NULL");
    });
  });
  await check("lookup functions are not executable by PUBLIC", async () => {
    const rows = await prisma.$queryRawUnsafe<{ proname: string; proacl: string }[]>(
      `SELECT proname, proacl::text FROM pg_proc WHERE proname IN ('app_company_by_slug','app_company_by_widget_key','app_refresh_token_lookup','app_login_lookup')`,
    );
    assert(rows.length === 4, "functions missing");
    for (const r of rows) assert(r.proacl && !/(^\{|,)=X\//.test(r.proacl) && r.proacl.includes("dispatchly_app=X"), `${r.proname}: ${r.proacl}`);
  });
  await check("slug and widget key formats are enforced; both are unique", async () => {
    await rolledBack(async (tx) => {
      await expectFail(tx, "uppercase slug", `UPDATE companies SET slug = 'Bad_Slug'`, "companies_slug_format");
      await expectFail(tx, "short widget key", `UPDATE companies SET "widgetKey" = 'wk_x'`, "companies_widget_key_format");
      await exec(tx, `INSERT INTO companies (id, name, slug, "updatedAt") VALUES ('00000000-0000-4000-8000-0000000000aa', 'Other', 'other-co', now())`);
      await expectFail(tx, "duplicate slug", `UPDATE companies SET slug = '${co.slug}' WHERE id = '00000000-0000-4000-8000-0000000000aa'`, "already exists");
    });
  });

  console.log("\ncompany settings");
  await check("leadSlaMinutes is 1..240 (default 15); defaultCityId must be one of the company's own cities", async () => {
    await rolledBack(async (tx) => {
      assert(co.defaultCityId === cities.find((c) => c.slug === "santa-aurelia")!.id, "seed default city");
      await expectFail(tx, "sla 0", `UPDATE companies SET "leadSlaMinutes" = 0`, "companies_lead_sla_range");
      await expectFail(tx, "sla 241", `UPDATE companies SET "leadSlaMinutes" = 241`, "companies_lead_sla_range");
      await exec(tx, `UPDATE companies SET "leadSlaMinutes" = 240`);
      await exec(tx, `INSERT INTO companies (id, name, slug, "updatedAt") VALUES ('00000000-0000-4000-8000-0000000000bb', 'Other', 'other-co', now())`);
      const [o] = await q<{ sla: number }>(tx, `SELECT "leadSlaMinutes" sla FROM companies WHERE id = '00000000-0000-4000-8000-0000000000bb'`);
      assert(o!.sla === 15, "default SLA should be 15");
      await expectFail(tx, "foreign city", `UPDATE companies SET "defaultCityId" = '${cityA.id}' WHERE id = '00000000-0000-4000-8000-0000000000bb'`, "companies_defaultCityId_id_fkey");
      const O = "00000000-0000-4000-8000-0000000000bb", OC = "00000000-0000-4000-8000-0000000000bc";
      await exec(tx, `INSERT INTO cities (id, "companyId", name, slug, "updatedAt") VALUES ('${OC}', '${O}', 'Other City', 'other-city', now())`);
      await exec(tx, `UPDATE companies SET "defaultCityId" = '${OC}' WHERE id = '${O}'`);
      await expectFail(tx, "delete default city", `DELETE FROM cities WHERE id = '${OC}'`, "companies_defaultCityId_id_fkey");
    });
  });

  console.log("\njob reference");
  await check("seeded references are JOB-000001..N per company and the counter matches", async () => {
    const [r] = await prisma.$queryRawUnsafe<{ n: bigint; distinct: bigint; mn: string; mx: string; counter: number }[]>(
      `SELECT count(*) n, count(DISTINCT reference) distinct, min(reference) mn, max(reference) mx,
              (SELECT last FROM company_counters WHERE key = 'job_reference' LIMIT 1) counter FROM jobs`,
    );
    const n = Number(r!.n);
    assert(n > 0 && Number(r!.distinct) === n, "references not unique");
    assert(r!.mn === "JOB-000001" && r!.mx === `JOB-${String(n).padStart(6, "0")}` && r!.counter === n, JSON.stringify(r, (_, v) => (typeof v === "bigint" ? Number(v) : v)));
  });
  await check("insert assigns the next reference under RLS; supplied/changed references are rejected; counter is private", async () => {
    await rolledBack(async (tx) => {
      const [j] = await q<Record<string, string>>(tx, `SELECT "serviceId", "customerId", "addressId", "cityId" FROM jobs LIMIT 1`);
      const [c0] = await q<{ last: number }>(tx, `SELECT last FROM company_counters WHERE key = 'job_reference'`);
      await as(tx, "CITY_MANAGER", { companyId: co.id, userId: mgrA, cityIds: [j!.cityId!] });
      const ins = `INSERT INTO jobs (id, "companyId", "cityId", "serviceId", "customerId", "addressId", "scheduledStart", "scheduledEnd", "updatedAt", reference)
                   VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, now(), now() + interval '2 hours', now(), $7) RETURNING reference`;
      const [a] = await q<{ reference: string }>(tx, ins, "00000000-0000-4000-8000-000000000a01", co.id, j!.cityId, j!.serviceId, j!.customerId, j!.addressId, "");
      assert(a!.reference === `JOB-${String(c0!.last + 1).padStart(6, "0")}`, `got ${a!.reference}`);
      const [b] = await q<{ reference: string }>(tx, ins, "00000000-0000-4000-8000-000000000a02", co.id, j!.cityId, j!.serviceId, j!.customerId, j!.addressId, "");
      assert(b!.reference === `JOB-${String(c0!.last + 2).padStart(6, "0")}`, `got ${b!.reference}`);
      await expectFail(tx, "supplied reference", ins, "generated by the database", "00000000-0000-4000-8000-000000000a03", co.id, j!.cityId, j!.serviceId, j!.customerId, j!.addressId, "JOB-999999");
      await expectFail(tx, "update reference", `UPDATE jobs SET reference = 'JOB-999999' WHERE id = '00000000-0000-4000-8000-000000000a01'`, "immutable");
      await expectFail(tx, "read counters as app role", `SELECT * FROM company_counters`, "permission denied");
      await expectFail(tx, "write counters as app role", `UPDATE company_counters SET last = 0`, "permission denied");
    });
  });

  console.log("\nrefresh_tokens (SYSTEM only)");
  await check("only SYSTEM can read or write; lookup by hash resolves the company", async () => {
    await rolledBack(async (tx) => {
      const hash = "a".repeat(64);
      const ins = `INSERT INTO refresh_tokens (id, "companyId", "userId", "familyId", "tokenHash", "expiresAt")
                   VALUES ('00000000-0000-4000-8000-000000000b01', $1::uuid, $2::uuid, '00000000-0000-4000-8000-000000000c01', $3, now() + interval '7 days')`;
      await as(tx, "SYSTEM", { companyId: co.id });
      await exec(tx, ins, co.id, mgrA, hash);
      const [seen] = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM refresh_tokens`);
      assert(Number(seen!.n) === 1, "SYSTEM should see its token");
      await exec(tx, `UPDATE refresh_tokens SET "revokedAt" = now() WHERE "tokenHash" = $1`, hash);
      for (const role of ["ADMIN", "CITY_MANAGER", "STAFF", "SUBCONTRACTOR"]) {
        await exec(tx, "RESET ROLE");
        await as(tx, role, { companyId: co.id, userId: mgrA, cityIds: [cityA.id] });
        const [n] = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM refresh_tokens`);
        assert(Number(n!.n) === 0, `${role} must not see refresh tokens`);
        await expectFail(tx, `${role} insert`, ins, "row-level security", co.id, mgrA, "b".repeat(64));
        const touched = await exec(tx, `UPDATE refresh_tokens SET "revokedAt" = NULL`);
        assert(touched === 0, `${role} must not update refresh tokens`);
      }
      await exec(tx, "RESET ROLE");
      await as(tx, "SYSTEM", { companyId: "00000000-0000-4000-8000-0000000000ff" });
      const [other] = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM refresh_tokens`);
      assert(Number(other!.n) === 0, "SYSTEM of another company must not see the token");
      const [l] = await q<{ companyId: string; userId: string; familyId: string }>(tx, `SELECT * FROM app_refresh_token_lookup($1)`, hash);
      assert(l && l.companyId === co.id && l.userId === mgrA, "lookup by hash failed");
      assert((await q(tx, `SELECT * FROM app_refresh_token_lookup($1)`, "c".repeat(64))).length === 0, "unknown hash must return nothing");
      await exec(tx, "RESET ROLE");
      await expectFail(tx, "short hash", ins, "refresh_tokens_hash_len", co.id, mgrA, "short");
    });
  });

  console.log("\nlead_events (city-scoped, append-only)");
  await check("a manager writes events only for leads in their own city, as themselves; reads only their city", async () => {
    await rolledBack(async (tx) => {
      const ins = `INSERT INTO lead_events (id, "companyId", "cityId", "leadId", kind, text, "actorId")
                   VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'NOTE', 'hello', $5::uuid) RETURNING id`;
      await as(tx, "CITY_MANAGER", mA);
      await q(tx, ins, "00000000-0000-4000-8000-000000000d01", co.id, cityA.id, leadA!.id, mgrA);
      await expectFail(tx, "lead in another city", ins, "row-level security", "00000000-0000-4000-8000-000000000d02", co.id, cityB.id, leadB!.id, mgrA);
      await expectFail(tx, "cityId does not match the lead", ins, "row-level security", "00000000-0000-4000-8000-000000000d03", co.id, cityA.id, leadB!.id, mgrA);
      await expectFail(tx, "spoofed actor", ins, "row-level security", "00000000-0000-4000-8000-000000000d04", co.id, cityA.id, leadA!.id, mgrB);
      await expectFail(tx, "system event (null actor) by a manager", ins, "row-level security", "00000000-0000-4000-8000-000000000d05", co.id, cityA.id, leadA!.id, null);
      const rows = await q<{ cityId: string }>(tx, `SELECT "cityId" FROM lead_events`);
      assert(rows.length > 0 && rows.every((r) => r.cityId === cityA.id), "manager must only see their own city's events");
      await expectFail(tx, "update", `UPDATE lead_events SET text = 'x'`, "permission denied");
      await expectFail(tx, "delete", `DELETE FROM lead_events`, "permission denied");
      await exec(tx, "RESET ROLE");
      await expectFail(tx, "owner update (append-only trigger)", `UPDATE lead_events SET text = 'x'`, "append-only");
      await as(tx, "SYSTEM", { companyId: co.id });
      await q(tx, ins, "00000000-0000-4000-8000-000000000d06", co.id, cityB.id, leadB!.id, null); // SYSTEM may write a null-actor event anywhere in the company
    });
  });
  await check("subcontractors and other companies see and write nothing", async () => {
    await rolledBack(async (tx) => {
      await as(tx, "SUBCONTRACTOR", { companyId: co.id, userId: sub, cityIds: cities.map((c) => c.id) });
      const [a] = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM lead_events`);
      const [b] = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM customer_notes`);
      assert(Number(a!.n) === 0 && Number(b!.n) === 0, "subcontractor sees timeline/notes");
      await expectFail(tx, "sub insert", `INSERT INTO lead_events (id, "companyId", "cityId", "leadId", kind, text, "actorId") VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3::uuid, 'NOTE', 'x', $4::uuid)`, "row-level security", co.id, cityA.id, leadA!.id, sub);
      await exec(tx, "RESET ROLE");
      await as(tx, "ADMIN", { companyId: "00000000-0000-4000-8000-0000000000ff", userId: mgrA });
      const [c] = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM lead_events`);
      const [d] = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM customer_notes`);
      assert(Number(c!.n) === 0 && Number(d!.n) === 0, "another company sees data");
    });
  });

  console.log("\ncustomer_notes (city-scoped)");
  await check("authors write as themselves in the customer's city; only author or admin edits/deletes", async () => {
    await rolledBack(async (tx) => {
      const ins = `INSERT INTO customer_notes (id, "companyId", "cityId", "customerId", body, "authorId")
                   VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'note', $5::uuid) RETURNING id`;
      await as(tx, "CITY_MANAGER", mA);
      await q(tx, ins, "00000000-0000-4000-8000-000000000e01", co.id, cityA.id, custA!.id, mgrA);
      await expectFail(tx, "spoofed author", ins, "row-level security", "00000000-0000-4000-8000-000000000e02", co.id, cityA.id, custA!.id, mgrB);
      await expectFail(tx, "wrong city for customer", ins, "row-level security", "00000000-0000-4000-8000-000000000e03", co.id, cityB.id, custA!.id, mgrA);
      assert((await exec(tx, `UPDATE customer_notes SET body = 'edited' WHERE id = '00000000-0000-4000-8000-000000000e01'`)) === 1, "author edits own note");
      assert((await exec(tx, `UPDATE customer_notes SET body = 'edited' WHERE "authorId" <> $1::uuid`, mgrA)) === 0, "must not edit others' notes");
      assert((await exec(tx, `DELETE FROM customer_notes WHERE "authorId" <> $1::uuid`, mgrA)) === 0, "must not delete others' notes");
      const rows = await q<{ cityId: string }>(tx, `SELECT "cityId" FROM customer_notes`);
      assert(rows.every((r) => r.cityId === cityA.id), "manager sees only own city's notes");
      await exec(tx, "RESET ROLE");
      await as(tx, "ADMIN", { companyId: co.id, userId: mgrA });
      assert((await exec(tx, `DELETE FROM customer_notes WHERE id = '00000000-0000-4000-8000-000000000e01'`)) === 1, "admin deletes any note");
    });
  });

  console.log("\nworking hours shape");
  await check("valid shapes pass, malformed shapes are rejected", async () => {
    await rolledBack(async (tx) => {
      const set = (v: string) => `UPDATE users SET "workingHours" = '${v}'::jsonb WHERE id = '${mgrA}'`;
      for (const ok of ['{"mon":[["08:00","12:00"],["13:00","17:00"]],"sun":[]}', "{}"]) await exec(tx, set(ok));
      await exec(tx, `UPDATE users SET "workingHours" = NULL WHERE id = '${mgrA}'`);
      for (const bad of ['[]', '{"monday":[["08:00","17:00"]]}', '{"mon":[["17:00","08:00"]]}', '{"mon":[["8:00","17:00"]]}', '{"mon":[["08:00","12:00"],["11:00","17:00"]]}', '{"mon":[["08:00"]]}', '{"mon":"08:00-17:00"}', '{"mon":[["24:00","25:00"]]}', '{"mon":[[8,17]]}']) {
        await expectFail(tx, bad, set(bad), "users_working_hours_shape");
      }
    });
  });

  console.log("\ninvoice reminders");
  await check("invoices.lastReminderAt exists, nullable timestamptz", async () => {
    const [c] = await prisma.$queryRawUnsafe<{ data_type: string; is_nullable: string }[]>(
      `SELECT data_type, is_nullable FROM information_schema.columns WHERE table_name = 'invoices' AND column_name = 'lastReminderAt'`,
    );
    assert(c && c.data_type === "timestamp with time zone" && c.is_nullable === "YES", JSON.stringify(c));
  });


  // ════════════════════════════════════════════════════════════════════════════════════════════════════════
  // Security review fixes (SEC-01 .. SEC-11). Each check below FAILS on the schema / seed from before the fix.
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════
  type Fx = { jobId: string; cityId: string; invoiceId: string; staffId: string; crewId: string; otherCityId: string };
  const [fx] = await prisma.$queryRawUnsafe<Fx[]>(
    `SELECT j.id AS "jobId", j."cityId", i.id AS "invoiceId", a."userId" AS "staffId",
            (SELECT u.id FROM users u JOIN user_cities uc ON uc."userId" = u.id
              WHERE u.role = 'SUBCONTRACTOR' AND uc."cityId" = j."cityId" ORDER BY u.id LIMIT 1) AS "crewId",
            (SELECT c.id FROM cities c WHERE c.id <> j."cityId" ORDER BY c.id LIMIT 1) AS "otherCityId"
       FROM jobs j JOIN invoices i ON i."jobId" = j.id
       JOIN job_assignments a ON a."jobId" = j.id AND a."isLead"
       JOIN users s ON s.id = a."userId" AND s.role = 'STAFF'
      WHERE EXISTS (SELECT 1 FROM users u JOIN user_cities uc ON uc."userId" = u.id WHERE u.role = 'SUBCONTRACTOR' AND uc."cityId" = j."cityId")
      ORDER BY j.id LIMIT 1`,
  );
  assert(fx, "no seeded job with an invoice, a staff lead and a subcontractor in its city");
  const adminId = (await prisma.$queryRawUnsafe<{ id: string }[]>(`SELECT id FROM users WHERE role = 'ADMIN' LIMIT 1`))[0]!.id;
  const mgrOf = (await prisma.$queryRawUnsafe<{ id: string }[]>(`SELECT u.id FROM users u JOIN user_cities uc ON uc."userId" = u.id WHERE u.role = 'CITY_MANAGER' AND uc."cityId" = $1::uuid LIMIT 1`, fx.cityId))[0]!.id;
  const ctxStaff = { companyId: co.id, userId: fx.staffId, cityIds: [fx.cityId] };
  const ctxCrew = { companyId: co.id, userId: fx.crewId, cityIds: [fx.cityId] };
  const ctxMgr = { companyId: co.id, userId: mgrOf, cityIds: [fx.cityId] };
  const ctxAdmin = { companyId: co.id, userId: adminId };
  /** As the owner: assign staff (payout 50 000) and crew (payout 90 000) to the fixture job and put it IN_PROGRESS. */
  const prep = async (tx: Tx, jobStatus = "IN_PROGRESS") => {
    await exec(tx, `INSERT INTO job_assignments (id, "companyId", "cityId", "jobId", "userId", "payoutMinor")
                    VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3::uuid, $4::uuid, 90000)
                    ON CONFLICT ("jobId", "userId") DO UPDATE SET "payoutMinor" = 90000`, co.id, fx.cityId, fx.jobId, fx.crewId);
    await exec(tx, `UPDATE job_assignments SET "payoutMinor" = 50000 WHERE "jobId" = $1::uuid AND "userId" = $2::uuid`, fx.jobId, fx.staffId);
    await exec(tx, `UPDATE jobs SET status = $2::"JobStatus" WHERE id = $1::uuid`, fx.jobId, jobStatus);
  };
  const insertPayment = `INSERT INTO payments (id, "companyId", "cityId", "invoiceId", "amountMinor", status, "updatedAt")
                         VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3::uuid, 10000, 'SUCCEEDED', now())`;
  const FIELD_ROLES = [["STAFF", ctxStaff], ["SUBCONTRACTOR", ctxCrew]] as const;

  console.log("\nSEC-01 money tables and payouts");
  await check("STAFF and SUBCONTRACTOR cannot read or write invoices, invoice lines or payments", async () => {
    await rolledBack(async (tx) => {
      await prep(tx);
      for (const [role, ctx] of FIELD_ROLES) {
        await exec(tx, "RESET ROLE");
        await as(tx, role, ctx);
        for (const t of ["invoices", "invoice_lines", "payments"]) {
          const [n] = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM ${t}`);
          assert(Number(n!.n) === 0, `${role} reads ${n!.n} rows of ${t}`);
        }
        await expectFail(tx, `${role} inserts a payment`, insertPayment, "row-level security", co.id, fx.cityId, fx.invoiceId);
        assert((await exec(tx, `UPDATE invoices SET "subtotalMinor" = 1, "totalMinor" = 1`)) === 0, `${role} rewrote an invoice total`);
        assert((await exec(tx, `UPDATE payments SET status = 'SUCCEEDED'`)) === 0, `${role} changed a payment`);
        assert((await exec(tx, `DELETE FROM invoice_lines`)) === 0, `${role} deleted invoice lines`);
      }
    });
  });
  await check("STAFF and SUBCONTRACTOR cannot mark a job PAID even when a successful payment exists", async () => {
    await rolledBack(async (tx) => {
      await prep(tx);
      await exec(tx, `UPDATE checklist_items SET done = true, "doneAt" = now(), "doneById" = $2::uuid WHERE "jobId" = $1::uuid`, fx.jobId, fx.staffId);
      await exec(tx, insertPayment, co.id, fx.cityId, fx.invoiceId); // as the owner (what a webhook would have written)
      for (const [role, ctx] of FIELD_ROLES) {
        await exec(tx, "RESET ROLE");
        await as(tx, role, ctx);
        await expectFail(tx, `${role} marks PAID`, `UPDATE jobs SET status = 'PAID' WHERE id = '${fx.jobId}'`, "cannot move job");
      }
    });
  });
  await check("a field role sees only its own job_assignments row (own payout, not the crew's)", async () => {
    await rolledBack(async (tx) => {
      await prep(tx);
      for (const [role, ctx] of FIELD_ROLES) {
        await exec(tx, "RESET ROLE");
        await as(tx, role, ctx);
        const rows = await q<{ userId: string; payoutMinor: number | null }>(tx, `SELECT "userId", "payoutMinor" FROM job_assignments WHERE "jobId" = '${fx.jobId}'`);
        assert(rows.length === 1 && rows[0]!.userId === ctx.userId, `${role} sees ${rows.length} assignment rows on the job`);
        const all = await q<{ userId: string }>(tx, `SELECT "userId" FROM job_assignments`);
        assert(all.every((r) => r.userId === ctx.userId), `${role} sees other people's assignments`);
        await expectFail(tx, `${role} edits a payout`, `INSERT INTO job_assignments (id, "companyId", "cityId", "jobId", "userId") VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3::uuid, $4::uuid)`, "row-level security", co.id, fx.cityId, fx.jobId, ctx.userId);
        assert((await exec(tx, `UPDATE job_assignments SET "payoutMinor" = 999999999`)) === 0, `${role} changed a payout`);
      }
    });
  });
  await check("a field role sees only the jobs it is assigned to", async () => {
    await rolledBack(async (tx) => {
      await prep(tx);
      for (const [role, ctx] of FIELD_ROLES) {
        const [expected] = await q<{ n: bigint }>(tx, `SELECT count(DISTINCT "jobId") n FROM job_assignments WHERE "userId" = $1::uuid`, ctx.userId);
        await exec(tx, "RESET ROLE");
        await as(tx, role, ctx);
        const [seen] = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM jobs`);
        assert(Number(seen!.n) === Number(expected!.n), `${role} sees ${seen!.n} jobs, is assigned to ${expected!.n}`);
        await exec(tx, "RESET ROLE");
      }
    });
  });
  await check("CITY_MANAGER reads payments and writes invoices, but cannot create or change a payment; ADMIN and SYSTEM can", async () => {
    await rolledBack(async (tx) => {
      await as(tx, "CITY_MANAGER", ctxMgr);
      const [p] = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM payments WHERE "cityId" = '${fx.cityId}'`);
      assert(Number(p!.n) > 0, "manager should read its city's payments");
      assert((await exec(tx, `UPDATE invoices SET "lastReminderAt" = now() WHERE id = '${fx.invoiceId}'`)) === 1, "manager should update invoices");
      await expectFail(tx, "manager inserts a payment", insertPayment, "row-level security", co.id, fx.cityId, fx.invoiceId);
      assert((await exec(tx, `UPDATE payments SET "refundedMinor" = 0 WHERE "invoiceId" = '${fx.invoiceId}'`)) === 0, "manager changed a payment");
      for (const [role, c] of [["ADMIN", ctxAdmin], ["SYSTEM", { companyId: co.id }]] as const) {
        await exec(tx, "RESET ROLE");
        await as(tx, role, c);
        await exec(tx, insertPayment, co.id, fx.cityId, fx.invoiceId);
      }
    });
  });

  console.log("\nSEC-03 crew cannot repoint a job");
  await check("a field role updates progress columns only: address, customer, city, service, schedule and soft-delete are refused", async () => {
    await rolledBack(async (tx) => {
      await prep(tx);
      const [other] = await q<{ addressId: string; customerId: string }>(tx, `SELECT a.id AS "addressId", a."customerId" FROM addresses a WHERE a."cityId" = $1::uuid LIMIT 1`, fx.otherCityId);
      for (const [role, ctx] of FIELD_ROLES) {
        await exec(tx, "RESET ROLE");
        await as(tx, role, ctx);
        const only = "progress fields";
        await expectFail(tx, `${role} repoints address`, `UPDATE jobs SET "addressId" = '${other!.addressId}' WHERE id = '${fx.jobId}'`, only);
        await expectFail(tx, `${role} repoints customer`, `UPDATE jobs SET "customerId" = '${other!.customerId}' WHERE id = '${fx.jobId}'`, only);
        await expectFail(tx, `${role} moves city`, `UPDATE jobs SET "cityId" = '${fx.otherCityId}' WHERE id = '${fx.jobId}'`, only);
        await expectFail(tx, `${role} reschedules`, `UPDATE jobs SET "scheduledStart" = now() WHERE id = '${fx.jobId}'`, only);
        await expectFail(tx, `${role} soft-deletes`, `UPDATE jobs SET "deletedAt" = now() WHERE id = '${fx.jobId}'`, only);
        await expectFail(tx, `${role} cancels`, `UPDATE jobs SET status = 'CANCELLED' WHERE id = '${fx.jobId}'`, "cannot move job");
        await expectFail(tx, `${role} inserts a job`, `INSERT INTO jobs (id, "companyId", "cityId", "serviceId", "customerId", "addressId", "scheduledStart", "scheduledEnd", "updatedAt")
          SELECT gen_random_uuid(), "companyId", "cityId", "serviceId", "customerId", "addressId", now(), now() + interval '1 hour', now() FROM jobs LIMIT 1`, "row-level security");
        assert((await exec(tx, `UPDATE jobs SET notes = 'arrived early', "onSiteMinutes" = 5 WHERE id = '${fx.jobId}'`)) === 1, `${role} must be able to update progress notes`);
        assert((await exec(tx, `DELETE FROM jobs WHERE id = '${fx.jobId}'`)) === 0, `${role} deleted a job`);
      }
    });
  });

  console.log("\nSEC-04 checklist");
  await check("crew cannot delete or add checklist items, so DONE with an incomplete checklist stays blocked", async () => {
    await rolledBack(async (tx) => {
      await prep(tx);
      await exec(tx, `UPDATE checklist_items SET done = false, "doneAt" = NULL, "doneById" = NULL WHERE "jobId" = $1::uuid`, fx.jobId);
      for (const [role, ctx] of FIELD_ROLES) {
        await exec(tx, "RESET ROLE");
        await as(tx, role, ctx);
        assert((await exec(tx, `DELETE FROM checklist_items WHERE "jobId" = '${fx.jobId}'`)) === 0, `${role} deleted checklist items`);
        await expectFail(tx, `${role} adds a ticked item`, `INSERT INTO checklist_items (id, "companyId", "cityId", "jobId", label, done) VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3::uuid, 'x', true)`, "row-level security", co.id, fx.cityId, fx.jobId);
        await expectFail(tx, `${role} marks DONE`, `UPDATE jobs SET status = 'DONE' WHERE id = '${fx.jobId}'`, "incomplete checklist");
      }
    });
  });
  await check("crew tick items as themselves only; label, sort and job cannot be edited; not after the job is DONE", async () => {
    await rolledBack(async (tx) => {
      await prep(tx);
      await exec(tx, `UPDATE checklist_items SET done = false, "doneAt" = NULL, "doneById" = NULL WHERE "jobId" = $1::uuid`, fx.jobId);
      await as(tx, "SUBCONTRACTOR", ctxCrew);
      const [item] = await q<{ id: string }>(tx, `SELECT id FROM checklist_items WHERE "jobId" = '${fx.jobId}' ORDER BY sort LIMIT 1`);
      const id = item!.id;
      assert((await exec(tx, `UPDATE checklist_items SET done = true, "doneAt" = now(), "doneById" = $2::uuid WHERE id = $1::uuid`, id, fx.crewId)) === 1, "tick as self");
      await expectFail(tx, "tick as someone else", `UPDATE checklist_items SET done = true, "doneById" = $2::uuid WHERE id = $1::uuid`, "signed-in user", id, fx.staffId);
      await expectFail(tx, "tick without attribution", `UPDATE checklist_items SET done = true, "doneById" = NULL WHERE id = $1::uuid`, "signed-in user", id);
      await expectFail(tx, "edit the label", `UPDATE checklist_items SET label = 'nothing to do' WHERE id = $1::uuid`, "only tick", id);
      await expectFail(tx, "move to another job", `UPDATE checklist_items SET "jobId" = (SELECT id FROM jobs WHERE id <> '${fx.jobId}' LIMIT 1) WHERE id = $1::uuid`, "another job", id);
      await exec(tx, "RESET ROLE");
      await exec(tx, `UPDATE checklist_items SET done = true, "doneAt" = now(), "doneById" = $2::uuid WHERE "jobId" = $1::uuid`, fx.jobId, fx.crewId);
      await exec(tx, `UPDATE jobs SET status = 'DONE' WHERE id = $1::uuid`, fx.jobId);
      await as(tx, "SUBCONTRACTOR", ctxCrew);
      assert((await exec(tx, `UPDATE checklist_items SET done = false, "doneAt" = NULL, "doneById" = NULL WHERE id = $1::uuid`, id)) === 0, "un-ticked an item of a DONE job");
    });
  });
  await check("managers add or remove checklist items only while the job is SCHEDULED", async () => {
    await rolledBack(async (tx) => {
      const add = `INSERT INTO checklist_items (id, "companyId", "cityId", "jobId", label) VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3::uuid, 'extra')`;
      await prep(tx, "IN_PROGRESS");
      await as(tx, "CITY_MANAGER", ctxMgr);
      assert((await exec(tx, `DELETE FROM checklist_items WHERE "jobId" = '${fx.jobId}'`)) === 0, "manager deleted items of an IN_PROGRESS job");
      await expectFail(tx, "manager adds to IN_PROGRESS job", add, "row-level security", co.id, fx.cityId, fx.jobId);
      assert((await exec(tx, `UPDATE checklist_items SET label = 'renamed' WHERE "jobId" = '${fx.jobId}'`)) > 0, "manager can still edit labels");
      await exec(tx, "RESET ROLE");
      await exec(tx, `UPDATE jobs SET status = 'SCHEDULED' WHERE id = $1::uuid`, fx.jobId);
      await as(tx, "CITY_MANAGER", ctxMgr);
      await exec(tx, add, co.id, fx.cityId, fx.jobId);
      assert((await exec(tx, `DELETE FROM checklist_items WHERE "jobId" = '${fx.jobId}'`)) > 0, "manager should delete items of a SCHEDULED job");
    });
  });

  console.log("\nSEC-02 users: secrets, pay and city scope");
  const SECRET_COLS = ["passwordHash", "totpSecretEnc", "rateMinor"];
  await check("no role can read or write passwordHash, totpSecretEnc or rateMinor through a table query", async () => {
    await rolledBack(async (tx) => {
      const roleCtx: [string, object][] = [["ADMIN", ctxAdmin], ["SYSTEM", { companyId: co.id }], ["CITY_MANAGER", ctxMgr], ["STAFF", ctxStaff], ["SUBCONTRACTOR", ctxCrew]];
      for (const [role, ctx] of roleCtx) {
        await exec(tx, "RESET ROLE");
        await as(tx, role, ctx);
        for (const c of SECRET_COLS) {
          await expectFail(tx, `${role} selects ${c}`, `SELECT "${c}" FROM users`, "permission denied");
          await expectFail(tx, `${role} selects ${c} by id`, `SELECT id FROM users WHERE "${c}" IS NOT NULL`, "permission denied");
        }
        await expectFail(tx, `${role} SELECT *`, `SELECT * FROM users`, "permission denied");
        await expectFail(tx, `${role} updates passwordHash`, `UPDATE users SET "passwordHash" = 'x' WHERE id = '${fx.staffId}'`, "permission denied");
        await expectFail(tx, `${role} updates rateMinor`, `UPDATE users SET "rateMinor" = 1 WHERE id = '${fx.staffId}'`, "permission denied");
        await expectFail(tx, `${role} updates totpSecretEnc`, `UPDATE users SET "totpSecretEnc" = 'x' WHERE id = '${fx.staffId}'`, "permission denied");
        await expectFail(tx, `${role} updates companyId`, `UPDATE users SET "companyId" = "companyId" WHERE id = '${fx.staffId}'`, "permission denied");
        const ok = await q<{ id: string }>(tx, `SELECT id, email, name, role, active, "workingHours" FROM users LIMIT 1`);
        assert(ok.length === 1, `${role} must still read the safe columns`);
      }
    });
  });
  await check("the readable column list is exactly: every users column except the three secrets (a new column fails closed)", async () => {
    const cols = await prisma.$queryRawUnsafe<{ column_name: string; ok: boolean }[]>(
      `SELECT column_name, has_column_privilege('dispatchly_app', 'public.users', column_name, 'SELECT') AS ok
         FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'users' ORDER BY ordinal_position`,
    );
    const denied = cols.filter((c) => !c.ok).map((c) => c.column_name).sort();
    assert(JSON.stringify(denied) === JSON.stringify([...SECRET_COLS].sort()), `unreadable columns: ${denied.join(", ")}`);
  });
  await check("login lookup still serves the credentials (SECURITY DEFINER), and /me-shaped reads work", async () => {
    await rolledBack(async (tx) => {
      const [u] = await q<{ email: string }>(tx, `SELECT email FROM users WHERE id = '${fx.staffId}'`);
      await as(tx, "SYSTEM", { companyId: co.id });
      const [l] = await q<{ passwordHash: string }>(tx, `SELECT "passwordHash" FROM app_login_lookup($1::uuid, $2)`, co.id, u!.email);
      assert(l && l.passwordHash.startsWith("$argon2id$"), "app_login_lookup returned no hash");
      await exec(tx, "RESET ROLE");
      await as(tx, "STAFF", ctxStaff);
      const me = await q<{ id: string }>(tx, `SELECT u.id, u."companyId", u.name, u.email, u.role, u.active, (SELECT count(*) FROM user_cities c WHERE c."userId" = u.id) AS cities FROM users u WHERE u.id = '${fx.staffId}' AND u."deletedAt" IS NULL`);
      assert(me.length === 1, "own row must be readable");
    });
  });
  await check("users, user_cities and user_services: STAFF and CITY_MANAGER see only self and people who share a city; ADMIN all; SUBCONTRACTOR self", async () => {
    await rolledBack(async (tx) => {
      const all = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM users`);
      const shared = (userId: string, cityId: string) =>
        q<{ id: string }>(tx, `SELECT u.id FROM users u WHERE u.id = $1::uuid OR EXISTS (SELECT 1 FROM user_cities uc WHERE uc."userId" = u.id AND uc."cityId" = $2::uuid) ORDER BY u.id`, userId, cityId);
      for (const [role, ctx] of [["STAFF", ctxStaff], ["CITY_MANAGER", ctxMgr]] as const) {
        const expected = (await shared(ctx.userId, fx.cityId)).map((r) => r.id);
        await exec(tx, "RESET ROLE");
        await as(tx, role, ctx);
        const seen = (await q<{ id: string }>(tx, `SELECT id FROM users ORDER BY id`)).map((r) => r.id);
        assert(JSON.stringify(seen) === JSON.stringify(expected), `${role} sees ${seen.length} users, expected ${expected.length} (self + same city)`);
        assert(seen.length < Number(all[0]!.n), `${role} sees the whole company`);
        const uc = await q<{ userId: string; cityId: string }>(tx, `SELECT "userId", "cityId" FROM user_cities`);
        assert(uc.every((r) => r.cityId === fx.cityId || r.userId === ctx.userId), `${role} sees city rows of other cities`);
        const us = await q<{ userId: string }>(tx, `SELECT DISTINCT "userId" FROM user_services`);
        assert(us.every((r) => expected.includes(r.userId)), `${role} sees services of users outside its cities`);
        await exec(tx, "RESET ROLE");
      }
      await as(tx, "SUBCONTRACTOR", ctxCrew);
      const own = await q<{ id: string }>(tx, `SELECT id FROM users`);
      assert(own.length === 1 && own[0]!.id === fx.crewId, "subcontractor must see only itself");
      await exec(tx, "RESET ROLE");
      await as(tx, "ADMIN", ctxAdmin);
      const adm = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM users`);
      assert(adm[0]!.n === all[0]!.n, "admin must see every user of the company");
    });
  });
  await check("app_user_rates(): self for STAFF, same-city people for a manager, everyone for ADMIN; none for other companies", async () => {
    await rolledBack(async (tx) => {
      const rates = (ctxRole: string, ctx: object) => async () => {
        await exec(tx, "RESET ROLE");
        await as(tx, ctxRole, ctx);
        return q<{ id: string; rateMinor: number | null }>(tx, `SELECT id, "rateMinor" FROM app_user_rates()`);
      };
      const staff = await rates("STAFF", ctxStaff)();
      assert(staff.length === 1 && staff[0]!.id === fx.staffId && staff[0]!.rateMinor !== null, "staff must read its own rate only");
      const sub = await rates("SUBCONTRACTOR", ctxCrew)();
      assert(sub.length === 1 && sub[0]!.id === fx.crewId && sub[0]!.rateMinor !== null, "subcontractor must read its own rate only");
      const mgr = await rates("CITY_MANAGER", ctxMgr)();
      assert(mgr.length > 1 && mgr.some((r) => r.id === fx.staffId) && mgr.some((r) => r.id === mgrOf), "manager reads same-city rates");
      const mgrIds = mgr.map((r) => r.id);
      await exec(tx, "RESET ROLE");
      const [outside] = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM users u WHERE u.id = ANY($1::uuid[]) AND u.id <> $2::uuid AND NOT EXISTS (SELECT 1 FROM user_cities uc WHERE uc."userId" = u.id AND uc."cityId" = $3::uuid)`, mgrIds, mgrOf, fx.cityId);
      assert(Number(outside!.n) === 0, "manager reads rates of people outside its cities");
      const adm = await rates("ADMIN", ctxAdmin)();
      await exec(tx, "RESET ROLE");
      const [total] = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM users`);
      assert(adm.length === Number(total!.n), `admin sees ${adm.length} of ${total!.n} rates`);
      await exec(tx, "RESET ROLE");
      await as(tx, "ADMIN", { companyId: "00000000-0000-4000-8000-0000000000ff", userId: adminId });
      assert((await q(tx, `SELECT * FROM app_user_rates()`)).length === 0, "another company's admin reads rates");
    });
  });
  await check("credential and rate setters: self or admin only, scoped to the caller's company", async () => {
    await rolledBack(async (tx) => {
      const hashOf = async (id: string) => {
        await exec(tx, "RESET ROLE");
        return (await q<{ passwordHash: string; totpSecretEnc: string | null; rateMinor: number | null }>(tx, `SELECT "passwordHash", "totpSecretEnc", "rateMinor" FROM users WHERE id = '${id}'`))[0]!;
      };
      await as(tx, "STAFF", ctxStaff);
      await exec(tx, `SELECT app_set_password_hash('${fx.staffId}'::uuid, '$argon2id$v=19$changed-by-self')`);
      await exec(tx, `SELECT app_set_totp_secret('${fx.staffId}'::uuid, 'enc:self')`);
      await expectFail(tx, "staff sets a colleague's password", `SELECT app_set_password_hash('${mgrOf}'::uuid, 'x')`, "not allowed");
      await expectFail(tx, "staff sets a colleague's 2FA", `SELECT app_set_totp_secret('${mgrOf}'::uuid, 'x')`, "not allowed");
      await expectFail(tx, "staff sets its own pay rate", `SELECT app_set_user_rate('${fx.staffId}'::uuid, 999999)`, "only an admin");
      const afterSelf = await hashOf(fx.staffId);
      assert(afterSelf.passwordHash === "$argon2id$v=19$changed-by-self" && afterSelf.totpSecretEnc === "enc:self", "self setters did not apply");
      await exec(tx, "RESET ROLE");
      await as(tx, "CITY_MANAGER", ctxMgr);
      await expectFail(tx, "manager sets a pay rate", `SELECT app_set_user_rate('${fx.staffId}'::uuid, 1)`, "only an admin");
      await exec(tx, "RESET ROLE");
      await as(tx, "ADMIN", ctxAdmin);
      await exec(tx, `SELECT app_set_user_rate('${fx.staffId}'::uuid, 12345)`);
      await exec(tx, `SELECT app_set_password_hash('${mgrOf}'::uuid, '$argon2id$v=19$reset-by-admin')`);
      await expectFail(tx, "negative rate", `SELECT app_set_user_rate('${fx.staffId}'::uuid, -1)`, "negative");
      await expectFail(tx, "empty hash", `SELECT app_set_password_hash('${mgrOf}'::uuid, '')`, "not allowed");
      const afterAdmin = await hashOf(fx.staffId);
      assert(afterAdmin.rateMinor === 12345, "admin rate change did not apply");
      await as(tx, "ADMIN", { companyId: "00000000-0000-4000-8000-0000000000ff", userId: adminId });
      await expectFail(tx, "another company's admin", `SELECT app_set_password_hash('${fx.staffId}'::uuid, 'x')`, "user not found");
      await exec(tx, "RESET ROLE");
      await as(tx, "STAFF", {}); // no company in the session
      await expectFail(tx, "no session", `SELECT app_set_password_hash('${fx.staffId}'::uuid, 'x')`, "not allowed");
    });
  });

  console.log("\nSEC-05 tenant-scoped foreign keys");
  await check("every foreign key between tenant tables includes companyId (new tables must too)", async () => {
    const bad = await prisma.$queryRawUnsafe<{ conname: string; tbl: string }[]>(
      `SELECT c.conname, c.conrelid::regclass::text AS tbl
         FROM pg_constraint c
         JOIN pg_attribute ca ON ca.attrelid = c.conrelid AND ca.attname = 'companyId' AND NOT ca.attisdropped
         JOIN pg_attribute pa ON pa.attrelid = c.confrelid AND pa.attname = 'companyId' AND NOT pa.attisdropped
        WHERE c.contype = 'f' AND c.connamespace = 'public'::regnamespace
          AND c.confrelid <> 'companies'::regclass
          AND NOT (ca.attnum = ANY (c.conkey) AND pa.attnum = ANY (c.confkey))`,
    );
    assert(bad.length === 0, `single-tenant-blind foreign keys: ${bad.map((b) => `${b.tbl}.${b.conname}`).join(", ")}`);
  });
  await check("a row cannot reference another company's customer, address, job, user or invoice", async () => {
    await rolledBack(async (tx) => {
      const B = "00000000-0000-4000-8000-0000000000b0", BC = "00000000-0000-4000-8000-0000000000b1", BCU = "00000000-0000-4000-8000-0000000000b2",
        BA = "00000000-0000-4000-8000-0000000000b3", BS = "00000000-0000-4000-8000-0000000000b4", BU = "00000000-0000-4000-8000-0000000000b5";
      await exec(tx, `INSERT INTO companies (id, name, slug, "updatedAt") VALUES ('${B}', 'Other Co', 'other-co-fk', now())`);
      await exec(tx, `INSERT INTO cities (id, "companyId", name, slug, "updatedAt") VALUES ('${BC}', '${B}', 'Other City', 'other-city', now())`);
      await exec(tx, `INSERT INTO customers (id, "companyId", "cityId", name, phone, "phoneNorm", "updatedAt") VALUES ('${BCU}', '${B}', '${BC}', 'Other Customer', '+63 900 000 0001', '+639000000001', now())`);
      await exec(tx, `INSERT INTO addresses (id, "companyId", "cityId", "customerId", line1, postcode, "updatedAt") VALUES ('${BA}', '${B}', '${BC}', '${BCU}', '1 Other St', 'X1', now())`);
      await exec(tx, `INSERT INTO services (id, "companyId", name, slug, "updatedAt") VALUES ('${BS}', '${B}', 'Other', 'other', now())`);
      await exec(tx, `INSERT INTO users (id, "companyId", email, name, "passwordHash", role, "updatedAt") VALUES ('${BU}', '${B}', 'x@other.test', 'Other User', 'x', 'STAFF', now())`);
      const [j] = await q<{ serviceId: string; customerId: string; addressId: string }>(tx, `SELECT "serviceId", "customerId", "addressId" FROM jobs WHERE id = '${fx.jobId}'`);
      const job = (customer: string, address: string, service: string) =>
        `INSERT INTO jobs (id, "companyId", "cityId", "serviceId", "customerId", "addressId", "scheduledStart", "scheduledEnd", "updatedAt")
         VALUES (gen_random_uuid(), '${co.id}', '${fx.cityId}', '${service}', '${customer}', '${address}', now(), now() + interval '1 hour', now())`;
      await expectFail(tx, "job -> other company's customer", job(BCU, j!.addressId, j!.serviceId), "foreign key");
      await expectFail(tx, "job -> other company's address", job(j!.customerId, BA, j!.serviceId), "foreign key");
      await expectFail(tx, "job -> other company's service", job(j!.customerId, j!.addressId, BS), "foreign key");
      await exec(tx, job(j!.customerId, j!.addressId, j!.serviceId)); // the same insert with its own company's rows is fine
      await expectFail(tx, "assignment -> other company's user", `INSERT INTO job_assignments (id, "companyId", "cityId", "jobId", "userId") VALUES (gen_random_uuid(), '${co.id}', '${fx.cityId}', '${fx.jobId}', '${BU}')`, "foreign key");
      await expectFail(tx, "other company's invoice for this company's job", `INSERT INTO invoices (id, "companyId", "cityId", "customerId", "jobId", number, "subtotalMinor", "totalMinor", "updatedAt") VALUES (gen_random_uuid(), '${B}', '${BC}', '${BCU}', '${fx.jobId}', 'INV-X', 100, 100, now())`, "foreign key");
      await expectFail(tx, "refresh token -> other company's user", `INSERT INTO refresh_tokens (id, "companyId", "userId", "familyId", "tokenHash", "expiresAt") VALUES (gen_random_uuid(), '${co.id}', '${BU}', gen_random_uuid(), '${"d".repeat(64)}', now() + interval '1 day')`, "foreign key");
    });
  });
  await check("city-scoped children cannot hang off a parent of another city (job -> address, assignment/checklist -> job, payment -> invoice)", async () => {
    await rolledBack(async (tx) => {
      const [o] = await q<{ addressId: string }>(tx, `SELECT id AS "addressId" FROM addresses WHERE "cityId" = '${fx.otherCityId}' LIMIT 1`);
      await expectFail(tx, "job in city A at an address of city B", `UPDATE jobs SET "addressId" = '${o!.addressId}' WHERE id = '${fx.jobId}'`, "foreign key");
      await expectFail(tx, "assignment filed under another city", `INSERT INTO job_assignments (id, "companyId", "cityId", "jobId", "userId") VALUES (gen_random_uuid(), '${co.id}', '${fx.otherCityId}', '${fx.jobId}', '${mgrOf}')`, "foreign key");
      await expectFail(tx, "checklist item filed under another city", `INSERT INTO checklist_items (id, "companyId", "cityId", "jobId", label) VALUES (gen_random_uuid(), '${co.id}', '${fx.otherCityId}', '${fx.jobId}', 'x')`, "foreign key");
      await expectFail(tx, "payment filed under another city", insertPayment, "foreign key", co.id, fx.otherCityId, fx.invoiceId);
    });
  });
  await check("nullable links still SET NULL on delete without touching companyId", async () => {
    await rolledBack(async (tx) => {
      const [b] = await q<{ jobId: string; bookingId: string }>(tx, `SELECT id AS "jobId", "bookingId" FROM jobs WHERE "bookingId" IS NOT NULL LIMIT 1`);
      await exec(tx, `DELETE FROM bookings WHERE id = '${b!.bookingId}'`);
      const [after] = await q<{ bookingId: string | null; companyId: string }>(tx, `SELECT "bookingId", "companyId" FROM jobs WHERE id = '${b!.jobId}'`);
      assert(after!.bookingId === null && after!.companyId === co.id, JSON.stringify(after));
      const N = "00000000-0000-4000-8000-0000000000c1";
      await exec(tx, `INSERT INTO customers (id, "companyId", "cityId", name, phone, "phoneNorm", "updatedAt") VALUES ('${N}', '${co.id}', '${fx.cityId}', 'Merge Target', '+63 900 000 0002', '+639000000002', now())`);
      const [dup] = await q<{ id: string }>(tx, `SELECT id FROM customers WHERE id <> '${N}' AND "cityId" = '${fx.cityId}' LIMIT 1`);
      await exec(tx, `UPDATE customers SET "mergedIntoId" = '${N}' WHERE id = '${dup!.id}'`);
      await exec(tx, `DELETE FROM customers WHERE id = '${N}'`);
      const [m] = await q<{ mergedIntoId: string | null; companyId: string }>(tx, `SELECT "mergedIntoId", "companyId" FROM customers WHERE id = '${dup!.id}'`);
      assert(m!.mergedIntoId === null && m!.companyId === co.id, JSON.stringify(m));
    });
  });

  console.log("\nSEC-07 append-only audit and routing decisions");
  await check("audit rows must carry the caller as actor (SYSTEM: no actor); forged actors are refused", async () => {
    await rolledBack(async (tx) => {
      const ins = `INSERT INTO audit_logs (id, "companyId", "actorId", action, entity, "entityId", reason) VALUES (gen_random_uuid(), $1::uuid, $2::uuid, 'OVERRIDE', 'lead', 'x', 'test')`;
      await as(tx, "STAFF", ctxStaff);
      await expectFail(tx, "staff forges an admin actor", ins, "row-level security", co.id, adminId);
      await expectFail(tx, "staff writes a NULL actor", ins, "row-level security", co.id, null);
      await exec(tx, ins, co.id, fx.staffId);
      await exec(tx, "RESET ROLE");
      await as(tx, "ADMIN", ctxAdmin);
      await expectFail(tx, "admin forges another actor", ins, "row-level security", co.id, fx.staffId);
      await exec(tx, "RESET ROLE");
      await as(tx, "SYSTEM", { companyId: co.id });
      await exec(tx, ins, co.id, null);
      await expectFail(tx, "SYSTEM names a user", ins, "row-level security", co.id, adminId);
    });
  });
  await check("lead_routing_decisions cannot be deleted by the app role or the owner directly, but deleting the lead still cascades", async () => {
    await rolledBack(async (tx) => {
      const [d] = await q<{ leadId: string; cityId: string }>(tx, `SELECT "leadId", "cityId" FROM lead_routing_decisions LIMIT 1`);
      await as(tx, "STAFF", { companyId: co.id, userId: fx.staffId, cityIds: [d!.cityId] });
      await expectFail(tx, "staff deletes decisions", `DELETE FROM lead_routing_decisions`, "permission denied");
      await exec(tx, "RESET ROLE");
      await as(tx, "ADMIN", ctxAdmin);
      await expectFail(tx, "admin deletes decisions", `DELETE FROM lead_routing_decisions`, "permission denied");
      await exec(tx, "RESET ROLE");
      await expectFail(tx, "owner deletes a decision", `DELETE FROM lead_routing_decisions WHERE "leadId" = '${d!.leadId}'`, "append-only");
      await expectFail(tx, "owner updates a decision", `UPDATE lead_routing_decisions SET rule = 'x'`, "append-only");
      await exec(tx, `UPDATE quotes SET "leadId" = NULL WHERE "leadId" = '${d!.leadId}'`);
      await exec(tx, `DELETE FROM leads WHERE id = '${d!.leadId}'`);
      const [left] = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM lead_routing_decisions WHERE "leadId" = '${d!.leadId}'`);
      assert(Number(left!.n) === 0, "deleting the lead should remove its decisions (cascade)");
    });
  });

  console.log("\nSEC-11 seed hygiene");
  await check("seeded quote tokens are long, unique and not derivable from the public seed string", async () => {
    const rows = await prisma.$queryRawUnsafe<{ publicToken: string }[]>(`SELECT "publicToken" FROM quotes`);
    assert(rows.length > 0, "no quotes");
    const legacy = (n: number) => {
      const h = createHash("sha1").update(`dispatchly-seed:quote-token:${n}`).digest("hex");
      return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
    };
    const guessable = new Set(Array.from({ length: rows.length + 50 }, (_, i) => legacy(i)));
    const hits = rows.filter((r) => guessable.has(r.publicToken)).length;
    assert(hits === 0, `${hits} quote tokens equal sha1(dispatchly-seed:quote-token:n)`);
    assert(rows.every((r) => r.publicToken.length >= 40), "tokens shorter than 40 characters");
    assert(new Set(rows.map((r) => r.publicToken)).size === rows.length, "duplicate tokens");
  });
  await check("demo-only guard: the seed disables the admin login on a non-local database; local stays demo", async () => {
    assert(isLocalTarget("postgresql://u:p@localhost:5432/x") && isLocalTarget("postgresql://u:p@127.0.0.1:55432/x"), "local hosts");
    assert(!isLocalTarget("postgresql://u:p@ep-demo.example.test/x") && !isLocalTarget(""), "remote host must not count as local");
    const [a] = await prisma.$queryRawUnsafe<{ passwordHash: string }[]>(`SELECT "passwordHash" FROM users WHERE role = 'ADMIN' LIMIT 1`);
    if (isLocalTarget()) assert(a!.passwordHash.startsWith("$argon2id$"), "local seed keeps the demo hash");
    else assert(process.env.SEED_DEMO_ADMIN_LOGIN === "1" || !a!.passwordHash.startsWith("$argon2id$"), "admin login must be disabled on a non-local seed");
  });

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    console.log(`failed: ${failures.join("; ")}`);
    process.exitCode = 1;
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
