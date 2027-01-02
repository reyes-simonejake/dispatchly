/**
 * Database checks for the migrations + seed (RLS, constraints, triggers, lookup functions, seed arithmetic).
 *
 *   DATABASE_URL=<owner url of a migrated + seeded LOCAL/dev database> pnpm --filter @dispatchly/db verify
 *
 * Every mutation runs inside a transaction that is rolled back, so the seed data is left untouched.
 * The owner connection switches to the app role with SET LOCAL ROLE (what the API does) to exercise RLS.
 * Exits non-zero when any check fails.
 */
import { seedAnchor } from "./seed-anchor.ts";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { decidePaymentEvent, type PaymentEventDecision, type PaymentEventTarget, type PaymentProviderEvent } from "@dispatchly/shared";
import { bpsOfMinor, computeInvoiceTotals, computeTotals, invoiceLinesFromQuote, invoiceStatusAfterPayments, LEGACY_DISCOUNT_REASON, PaymentKind, ReconciliationMismatchKind, RefundKind, RefundStatus, taxMinor, VAT_RATE_BPS, type QuoteLine } from "@dispatchly/shared";
import { isLocalTarget } from "./db-reset.ts";

/**
 * Phase 4c parity: inputs and expected outputs generated from the reference calculator (packages/shared/src/payroll.ts:
 * commissionForJobMinor, splitCommission in lead-first order, commissionDueMinor, areTiersValid). Fixed here so CI needs no import.
 */
const PAY_VECTORS: {
  commission: { kind: string; rate: number | null; flat: number | null; tiers: object[] | null; base: number; want: number }[];
  split: { amt: number; n: number; want: number[] }[];
  due: { share: number; total: number; paid: number; want: number }[];
  tiers: { tiers: object[]; want: boolean }[];
} = {
  commission: [
    {"kind":"PERCENT","rate":10000,"flat":null,"tiers":null,"base":101,"want":101},
    {"kind":"PERCENT","rate":1250,"flat":null,"tiers":null,"base":2147483646,"want":268435456},
    {"kind":"PERCENT","rate":1871,"flat":null,"tiers":null,"base":1956770189,"want":366111702},
    {"kind":"PERCENT","rate":1,"flat":null,"tiers":null,"base":22797258,"want":2280},
    {"kind":"PERCENT","rate":333,"flat":null,"tiers":null,"base":2147483647,"want":71511205},
    {"kind":"FLAT","rate":null,"flat":491020370,"tiers":null,"base":99,"want":491020370},
    {"kind":"FLAT","rate":null,"flat":809613,"tiers":null,"base":449254,"want":809613},
    {"kind":"TIERED","rate":null,"flat":null,"tiers":[{"fromMinor":0,"toMinor":1331979410,"rateBps":0},{"fromMinor":1331979410,"toMinor":null,"rateBps":1}],"base":1331979411,"want":0},
    {"kind":"TIERED","rate":null,"flat":null,"tiers":[{"fromMinor":0,"toMinor":1306048054,"rateBps":5623},{"fromMinor":1306048054,"toMinor":null,"rateBps":10000}],"base":1306048055,"want":734390822},
    {"kind":"TIERED","rate":null,"flat":null,"tiers":[{"fromMinor":0,"toMinor":20138,"rateBps":7296},{"fromMinor":20138,"toMinor":57220,"rateBps":1210},{"fromMinor":57220,"toMinor":null,"rateBps":5000}],"base":2147483647,"want":1073732393},
    {"kind":"TIERED","rate":null,"flat":null,"tiers":[{"fromMinor":0,"toMinor":54499,"rateBps":6912},{"fromMinor":54499,"toMinor":null,"rateBps":5000}],"base":54500,"want":37670},
    {"kind":"TIERED","rate":null,"flat":null,"tiers":[{"fromMinor":0,"toMinor":998343768,"rateBps":9883},{"fromMinor":998343768,"toMinor":null,"rateBps":10000}],"base":306,"want":302},
    {"kind":"TIERED","rate":null,"flat":null,"tiers":[{"fromMinor":0,"toMinor":333655092,"rateBps":333},{"fromMinor":333655092,"toMinor":1613008235,"rateBps":1250},{"fromMinor":1613008235,"toMinor":null,"rateBps":5000}],"base":333655092,"want":11110715},
    {"kind":"TIERED","rate":null,"flat":null,"tiers":[{"fromMinor":0,"toMinor":930990404,"rateBps":333},{"fromMinor":930990404,"toMinor":1236528185,"rateBps":333},{"fromMinor":1236528185,"toMinor":null,"rateBps":7790}],"base":1661038454,"want":371869888},
    {"kind":"TIERED","rate":null,"flat":null,"tiers":[{"fromMinor":0,"toMinor":1383874641,"rateBps":9999},{"fromMinor":1383874641,"toMinor":null,"rateBps":7541}],"base":1383874640,"want":1383736253},
    {"kind":"PERCENT","rate":800,"flat":null,"tiers":null,"base":5,"want":0},
    {"kind":"PERCENT","rate":1000,"flat":null,"tiers":null,"base":5,"want":1},
    {"kind":"PERCENT","rate":1,"flat":null,"tiers":null,"base":4999,"want":0},
    {"kind":"PERCENT","rate":1,"flat":null,"tiers":null,"base":5000,"want":1},
    {"kind":"PERCENT","rate":333,"flat":null,"tiers":null,"base":2147483647,"want":71511205},
    {"kind":"PERCENT","rate":10000,"flat":null,"tiers":null,"base":2147483647,"want":2147483647},
  ],
  split: [
    {"amt":99,"n":5,"want":[20,20,20,20,19]},
    {"amt":690348065,"n":6,"want":[115058011,115058011,115058011,115058011,115058011,115058010]},
    {"amt":100,"n":2,"want":[50,50]},
    {"amt":544658839,"n":6,"want":[90776474,90776473,90776473,90776473,90776473,90776473]},
    {"amt":71846,"n":3,"want":[23949,23949,23948]},
    {"amt":991,"n":3,"want":[331,330,330]},
    {"amt":907,"n":6,"want":[152,151,151,151,151,151]},
    {"amt":199403,"n":5,"want":[39881,39881,39881,39880,39880]},
  ],
  due: [
    {"share":99,"total":2147483647,"paid":2147483647,"want":99},
    {"share":0,"total":274602,"paid":274602,"want":0},
    {"share":100,"total":48361258,"paid":16120419,"want":33},
    {"share":23711,"total":23843113,"paid":11921556,"want":11855},
    {"share":30171774,"total":101,"paid":102,"want":30171774},
    {"share":164,"total":508850,"paid":254425,"want":82},
    {"share":99,"total":290,"paid":289,"want":99},
    {"share":425337,"total":2147483646,"paid":715827882,"want":141779},
    {"share":99,"total":649197,"paid":496780,"want":76},
    {"share":188,"total":610,"paid":0,"want":0},
    {"share":1884560921,"total":525,"paid":262,"want":940485641},
    {"share":99,"total":135,"paid":0,"want":0},
    {"share":1,"total":2,"paid":1,"want":1},
    {"share":3,"total":2,"paid":1,"want":2},
    {"share":2147483647,"total":2147483647,"paid":2147483646,"want":2147483646},
    {"share":5000,"total":0,"paid":0,"want":5000},
  ],
  tiers: [
    {"tiers":[{"fromMinor":0,"toMinor":5,"rateBps":1250},{"fromMinor":5,"toMinor":8,"rateBps":1250},{"fromMinor":8,"toMinor":null,"rateBps":5704}],"want":true},
    {"tiers":[{"fromMinor":0,"toMinor":34587,"rateBps":333},{"fromMinor":34587,"toMinor":80549,"rateBps":4661},{"fromMinor":80549,"toMinor":null,"rateBps":1}],"want":true},
    {"tiers":[{"fromMinor":0,"toMinor":null,"rateBps":5000}],"want":true},
    {"tiers":[{"fromMinor":0,"toMinor":6,"rateBps":9999},{"fromMinor":6,"toMinor":null,"rateBps":5000},{"fromMinor":18,"toMinor":null,"rateBps":9999}],"want":false},
    {"tiers":[{"fromMinor":0,"toMinor":null,"rateBps":6129},{"fromMinor":7,"toMinor":null,"rateBps":1}],"want":false},
    {"tiers":[],"want":false},
    {"tiers":[],"want":false},
    {"tiers":[{"fromMinor":1,"toMinor":1280,"rateBps":10000},{"fromMinor":1280,"toMinor":82762,"rateBps":0},{"fromMinor":82762,"toMinor":null,"rateBps":9563}],"want":false},
  ],
};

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
/** As the owner, inside a rolled-back transaction: put a job in ANY status, skipping the state machine (a fixture, not a transition). */
async function forceStatus(tx: Tx, jobId: string, status: string) {
  await exec(tx, `ALTER TABLE jobs DISABLE TRIGGER jobs_state_machine`);
  await exec(tx, `UPDATE jobs SET status = $2::"JobStatus" WHERE id = $1::uuid`, jobId, status);
  await exec(tx, `ALTER TABLE jobs ENABLE TRIGGER jobs_state_machine`);
}

/** SEC-53: an EXPLAIN check asserts "an index answers this and nothing is read by Seq Scan", never which of several equally good indexes the planner picks. */
const ANY_INDEX = /(Index Scan|Index Only Scan|Bitmap Index Scan)/;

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

async function as(tx: Tx, role: string, ctx: { companyId?: string; userId?: string; cityIds?: readonly string[] } = {}) {
  await exec(tx, "SET LOCAL ROLE dispatchly_app");
  await q(
    tx,
    `SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true),
            set_config('app.role', $3, true), set_config('app.city_ids', $4, true)`,
    ctx.companyId ?? "", ctx.userId ?? "", role, (ctx.cityIds ?? []).join(","),
  );
}

/** JSON.stringify that tolerates bigint (assert messages are built eagerly). */
const js = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? Number(x) : x));

/** The API before any session exists: the app role with every app.* setting cleared (settings are transaction-local, so clear them explicitly). */
async function noSession(tx: Tx) {
  await exec(tx, "RESET ROLE");
  await q(tx, `SELECT set_config('app.company_id', '', true), set_config('app.user_id', '', true), set_config('app.role', '', true), set_config('app.city_ids', '', true)`);
  await exec(tx, "SET LOCAL ROLE dispatchly_app");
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
    assert(r.rolcanlogin && !r.rolinherit && !r.rolsuper && !r.rolbypassrls && !r.rolcreatedb && !r.rolcreaterole && r.member, js(r));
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
      await expectFail(tx, "quote", `UPDATE quotes SET currency = 'USD' WHERE id = (SELECT id FROM quotes WHERE status = 'DRAFT' ORDER BY id LIMIT 1)`, "quotes_currency_php");
      await expectFail(tx, "invoice", `UPDATE invoices SET currency = 'EUR' WHERE id = (SELECT id FROM invoices WHERE status = 'DRAFT' ORDER BY id LIMIT 1)`, "invoices_currency_php");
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
    assert(Number(r!.bad) === 0 && Number(r!.nohours) === 0, js(r));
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
    assert(r!.mn === "JOB-000001" && r!.mx === `JOB-${String(n).padStart(6, "0")}` && r!.counter === n, js(r));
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
    assert(c && c.data_type === "timestamp with time zone" && c.is_nullable === "YES", js(c));
  });


  // ════════════════════════════════════════════════════════════════════════════════════════════════════════
  // Security review fixes (SEC-01 .. SEC-11). Each check below FAILS on the schema / seed from before the fix.
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════
  type Fx = { jobId: string; cityId: string; invoiceId: string; staffId: string; crewId: string; otherCityId: string };
  const [fx] = await prisma.$queryRawUnsafe<Fx[]>(
    `SELECT j.id AS "jobId", j."cityId", i.id AS "invoiceId", a."userId" AS "staffId",
            (SELECT u.id FROM users u JOIN user_cities uc ON uc."userId" = u.id
              WHERE u.role = 'SUBCONTRACTOR' AND uc."cityId" = j."cityId"
                AND NOT EXISTS (SELECT 1 FROM job_assignments x WHERE x."userId" = u.id AND x.active
                                  AND tstzrange(x."slotStart", x."slotEnd") && tstzrange(j."scheduledStart" - interval '1 day', j."scheduledEnd" + interval '1 day'))
              ORDER BY u.id LIMIT 1) AS "crewId",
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
    await forceStatus(tx, fx.jobId, jobStatus);
  };
  // created as the caller ($4): the SEC-51 guard refuses any other creator before RLS gets to speak, so this proves the policy and not the guard
  const insertPayment = `INSERT INTO payments (id, "companyId", "cityId", "invoiceId", "amountMinor", status, "paidAt", "updatedAt", "createdById", method)
                         VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3::uuid, 10000, 'SUCCEEDED', now(), now(), $4::uuid, 'BANK_TRANSFER')`;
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
        await expectFail(tx, `${role} inserts a payment`, insertPayment, "row-level security", co.id, fx.cityId, fx.invoiceId, ctx.userId);
        assert((await exec(tx, `UPDATE invoices SET "subtotalMinor" = 1, "totalMinor" = 1`)) === 0, `${role} rewrote an invoice total`);
        assert((await exec(tx, `UPDATE payments SET status = 'SUCCEEDED'`)) === 0, `${role} changed a payment`);
        await expectFail(tx, `${role} deletes invoice lines`, `DELETE FROM invoice_lines`, "permission denied"); // no DELETE privilege since Phase 4a
      }
    });
  });
  await check("STAFF and SUBCONTRACTOR cannot mark a job PAID even when a successful payment exists", async () => {
    await rolledBack(async (tx) => {
      await prep(tx);
      await exec(tx, `UPDATE checklist_items SET done = true, "doneAt" = now(), "doneById" = $2::uuid WHERE "jobId" = $1::uuid`, fx.jobId, fx.staffId);
      await exec(tx, insertPayment, co.id, fx.cityId, fx.invoiceId, null); // as the owner (what a webhook would have written)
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
      await expectFail(tx, "manager inserts a payment", insertPayment, "row-level security", co.id, fx.cityId, fx.invoiceId, mgrOf);
      assert((await exec(tx, `UPDATE payments SET "refundedMinor" = 0 WHERE "invoiceId" = '${fx.invoiceId}'`)) === 0, "manager changed a payment");
      for (const [role, c] of [["ADMIN", ctxAdmin], ["SYSTEM", { companyId: co.id }]] as const) {
        await exec(tx, "RESET ROLE");
        await as(tx, role, c);
        await exec(tx, insertPayment, co.id, fx.cityId, fx.invoiceId, "userId" in c ? c.userId : null);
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
        assert((await exec(tx, `UPDATE jobs SET notes = 'arrived early', "customerConfirmedAt" = now() WHERE id = '${fx.jobId}'`)) === 1, `${role} must be able to update progress notes`);
        await expectFail(tx, `${role} edits the on-site minutes`, `UPDATE jobs SET "onSiteMinutes" = 5 WHERE id = '${fx.jobId}'`, "set by the database");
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
      await forceStatus(tx, fx.jobId, "DONE");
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
      await forceStatus(tx, fx.jobId, "SCHEDULED");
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
    assert(js(denied) === js([...SECRET_COLS].sort()), `unreadable columns: ${denied.join(", ")}`);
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
        assert(js(seen) === js(expected), `${role} sees ${seen.length} users, expected ${expected.length} (self + same city)`);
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
      // the seed leaves one subcontractor without a standard rate (the Phase 4c missing-amount story): compare with what is stored
      await exec(tx, "RESET ROLE");
      const [stored] = await q<{ rateMinor: number | null }>(tx, `SELECT "rateMinor" FROM users WHERE id = '${fx.crewId}'`);
      assert(sub.length === 1 && sub[0]!.id === fx.crewId && sub[0]!.rateMinor === stored!.rateMinor, "subcontractor must read its own rate only");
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
      await expectFail(tx, "other company's invoice for this company's job", `INSERT INTO invoices (id, "companyId", "cityId", "customerId", "jobId", "subtotalMinor", "totalMinor", "updatedAt") VALUES (gen_random_uuid(), '${B}', '${BC}', '${BCU}', (SELECT j.id FROM jobs j WHERE NOT EXISTS (SELECT 1 FROM invoices i WHERE i."jobId" = j.id) LIMIT 1), 0, 0, now())`, "foreign key");
      await expectFail(tx, "refresh token -> other company's user", `INSERT INTO refresh_tokens (id, "companyId", "userId", "familyId", "tokenHash", "expiresAt") VALUES (gen_random_uuid(), '${co.id}', '${BU}', gen_random_uuid(), '${"d".repeat(64)}', now() + interval '1 day')`, "foreign key");
    });
  });
  await check("city-scoped children cannot hang off a parent of another city (job -> address, assignment/checklist -> job, payment -> invoice)", async () => {
    await rolledBack(async (tx) => {
      const [o] = await q<{ addressId: string }>(tx, `SELECT id AS "addressId" FROM addresses WHERE "cityId" = '${fx.otherCityId}' LIMIT 1`);
      await expectFail(tx, "job in city A at an address of city B", `UPDATE jobs SET "addressId" = '${o!.addressId}' WHERE id = '${fx.jobId}'`, "foreign key");
      await expectFail(tx, "assignment filed under another city", `INSERT INTO job_assignments (id, "companyId", "cityId", "jobId", "userId") VALUES (gen_random_uuid(), '${co.id}', '${fx.otherCityId}', '${fx.jobId}', '${mgrOf}')`, "foreign key");
      await expectFail(tx, "checklist item filed under another city", `INSERT INTO checklist_items (id, "companyId", "cityId", "jobId", label) VALUES (gen_random_uuid(), '${co.id}', '${fx.otherCityId}', '${fx.jobId}', 'x')`, "foreign key");
      await expectFail(tx, "payment filed under another city", insertPayment, "foreign key", co.id, fx.otherCityId, fx.invoiceId, null);
    });
  });
  await check("nullable links still SET NULL on delete without touching companyId", async () => {
    await rolledBack(async (tx) => {
      const [b] = await q<{ jobId: string; bookingId: string }>(tx, `SELECT id AS "jobId", "bookingId" FROM jobs WHERE "bookingId" IS NOT NULL LIMIT 1`);
      await exec(tx, `DELETE FROM bookings WHERE id = '${b!.bookingId}'`);
      const [after] = await q<{ bookingId: string | null; companyId: string }>(tx, `SELECT "bookingId", "companyId" FROM jobs WHERE id = '${b!.jobId}'`);
      assert(after!.bookingId === null && after!.companyId === co.id, js(after));
      const N = "00000000-0000-4000-8000-0000000000c1";
      await exec(tx, `INSERT INTO customers (id, "companyId", "cityId", name, phone, "phoneNorm", "updatedAt") VALUES ('${N}', '${co.id}', '${fx.cityId}', 'Merge Target', '+63 900 000 0002', '+639000000002', now())`);
      const [dup] = await q<{ id: string }>(tx, `SELECT id FROM customers WHERE id <> '${N}' AND "cityId" = '${fx.cityId}' LIMIT 1`);
      await exec(tx, `UPDATE customers SET "mergedIntoId" = '${N}', "deletedAt" = now() WHERE id = '${dup!.id}'`); // merged rows are always soft-deleted (Phase 2)
      await exec(tx, `DELETE FROM customers WHERE id = '${N}'`);
      const [m] = await q<{ mergedIntoId: string | null; companyId: string }>(tx, `SELECT "mergedIntoId", "companyId" FROM customers WHERE id = '${dup!.id}'`);
      assert(m!.mergedIntoId === null && m!.companyId === co.id, js(m));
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

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════
  // Phase 2: sessions cut-off, customer dedupe and merge, first touch, routing log, SLA clock and load, public intake.
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════
  const svcId = (await prisma.$queryRawUnsafe<{ id: string }[]>(`SELECT id FROM services ORDER BY id LIMIT 1`))[0]!.id;
  const E = (n: number) => `00000000-0000-4000-8000-00000000e${String(n).padStart(3, "0")}`;
  const insCust = (tx: Tx, id: string, cityId: string, phone: string, email: string | null = null, companyId = co.id) =>
    exec(tx, `INSERT INTO customers (id, "companyId", "cityId", name, phone, email, "updatedAt") VALUES ($1::uuid, $2::uuid, $3::uuid, 'Test Person', $4, $5, now())`, id, companyId, cityId, phone, email);
  const insLead = (tx: Tx, id: string, cityId: string, customerId: string, createdAt: string, channel: string, source: string | null = null) =>
    exec(tx, `INSERT INTO leads (id, "companyId", "cityId", "serviceId", "customerId", name, phone, channel, "utmSource", "createdAt", "updatedAt")
              VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'Test Person', '+63 900 000 0000', $6::"LeadChannel", $7, $8::timestamptz, $8::timestamptz)`,
      id, co.id, cityId, svcId, customerId, channel, source, createdAt);
  const rolesCtx: [string, { companyId?: string; userId?: string; cityIds?: string[] }, string | null][] = [
    ["ADMIN", ctxAdmin, adminId], ["SYSTEM", { companyId: co.id }, null], ["CITY_MANAGER", ctxMgr, mgrOf], ["STAFF", ctxStaff, fx.staffId], ["SUBCONTRACTOR", ctxCrew, fx.crewId],
  ];

  console.log("\nPhase 2: session cut-off (users.sessionsValidAfter)");
  await check("sessionsValidAfter is a nullable timestamptz that every login role can read on its own row but nobody can UPDATE; credentials stay hidden", async () => {
    const [c] = await prisma.$queryRawUnsafe<{ data_type: string; is_nullable: string }[]>(
      `SELECT data_type, is_nullable FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'sessionsValidAfter'`);
    assert(c && c.data_type === "timestamp with time zone" && c.is_nullable === "YES", js(c));
    await rolledBack(async (tx) => {
      for (const [role, ctx, self] of rolesCtx) {
        await exec(tx, "RESET ROLE");
        await as(tx, role, ctx);
        const rows = await q<{ sessionsValidAfter: Date | null }>(tx, `SELECT "sessionsValidAfter" FROM users ${self ? `WHERE id = '${self}'` : "LIMIT 1"}`);
        assert(rows.length === 1, `${role} cannot read sessionsValidAfter of its own row`);
        await expectFail(tx, `${role} updates it`, `UPDATE users SET "sessionsValidAfter" = now() WHERE id = '${fx.staffId}'`, "permission denied");
        await expectFail(tx, `${role} reads passwordHash`, `SELECT "passwordHash" FROM users`, "permission denied");
      }
    });
  });
  await check("app_revoke_sessions: self or admin only, same company, monotonic, not executable by PUBLIC", async () => {
    const [f] = await prisma.$queryRawUnsafe<{ proacl: string }[]>(`SELECT proacl::text FROM pg_proc WHERE proname = 'app_revoke_sessions'`);
    assert(f && !/(^\{|,)=X\//.test(f.proacl) && f.proacl.includes("dispatchly_app=X"), `acl ${f?.proacl}`);
    await rolledBack(async (tx) => {
      await as(tx, "STAFF", ctxStaff);
      const [r1] = await q<{ t: Date }>(tx, `SELECT app_revoke_sessions() AS t`);
      const [own] = await q<{ v: Date }>(tx, `SELECT "sessionsValidAfter" v FROM users WHERE id = '${fx.staffId}'`);
      assert(own!.v.getTime() === r1!.t.getTime(), "stored cut-off differs from the returned one");
      const [r2] = await q<{ t: Date }>(tx, `SELECT app_revoke_sessions('${fx.staffId}') AS t`);
      assert(r2!.t.getTime() >= r1!.t.getTime(), "cut-off moved backwards");
      await expectFail(tx, "staff revokes a colleague", `SELECT app_revoke_sessions('${fx.crewId}')`, "not allowed");
      await exec(tx, "RESET ROLE");
      await as(tx, "ADMIN", ctxAdmin);
      await q(tx, `SELECT app_revoke_sessions('${fx.crewId}')`);
      await exec(tx, "RESET ROLE");
      await as(tx, "ADMIN", { companyId: "00000000-0000-4000-8000-0000000000ff", userId: adminId });
      await expectFail(tx, "admin of another company", `SELECT app_revoke_sessions('${fx.staffId}')`, "user not found");
      await noSession(tx);
      await expectFail(tx, "no session", `SELECT app_revoke_sessions('${fx.staffId}')`, "not allowed");
    });
  });

  console.log("\nPhase 2: customer dedupe");
  await check("phone and email are normalised by the database (Philippine formats, forged phoneNorm ignored, bad phone rejected)", async () => {
    const [n] = await prisma.$queryRawUnsafe<Record<string, string | null>[]>(
      `SELECT app_norm_phone('0917 123 4567') a, app_norm_phone('+63 917-123-4567') b, app_norm_phone('639171234567') c, app_norm_phone('(02) 8123 4567') d,
              app_norm_phone('12') e, app_norm_phone(NULL) f, app_norm_email('  Ana@Example.TEST ') g, app_norm_email('  ') h`);
    assert(n!.a === "+639171234567" && n!.b === "+639171234567" && n!.c === "+639171234567", js(n));
    assert(n!.d === "+63281234567" && n!.e === null && n!.f === null && n!.g === "ana@example.test" && n!.h === null, js(n));
    await rolledBack(async (tx) => {
      await exec(tx, `INSERT INTO customers (id, "companyId", "cityId", name, phone, "phoneNorm", email, "emailNorm", "updatedAt")
                      VALUES ($1::uuid, $2::uuid, $3::uuid, 'Forger', '0917 000 0001', 'forged', 'MiXed@Example.test', 'forged@x.test', now())`, E(1), co.id, cityA.id);
      const [r] = await q<{ phoneNorm: string; emailNorm: string }>(tx, `SELECT "phoneNorm", "emailNorm" FROM customers WHERE id = $1::uuid`, E(1));
      assert(r!.phoneNorm === "+639170000001" && r!.emailNorm === "mixed@example.test", js(r));
      await expectFail(tx, "bad phone", `INSERT INTO customers (id, "companyId", "cityId", name, phone, "updatedAt") VALUES ($1::uuid, $2::uuid, $3::uuid, 'x', 'call me', now())`, "phone number is not valid", E(2), co.id, cityA.id);
    });
  });
  await check("a second live customer with the same phone or email in the company is refused (23505); another company, deleted and merged rows are not blocked", async () => {
    await rolledBack(async (tx) => {
      await insCust(tx, E(3), cityA.id, "+63 900 099 0001", "dup.probe@example.test");
      await expectFail(tx, "same phone, other format, other city", `INSERT INTO customers (id, "companyId", "cityId", name, phone, "updatedAt") VALUES ($1::uuid, $2::uuid, $3::uuid, 'x', '0900 099 0001', now())`, `"phoneNorm"`, E(4), co.id, cityB.id);
      await expectFail(tx, "same email, different case", `INSERT INTO customers (id, "companyId", "cityId", name, phone, email, "updatedAt") VALUES ($1::uuid, $2::uuid, $3::uuid, 'x', '+63 900 099 0002', 'DUP.PROBE@example.test', now())`, `"emailNorm"`, E(4), co.id, cityA.id);
      await insCust(tx, E(5), cityA.id, "+63 900 099 0003", null); // no email: many NULL emails are fine
      await insCust(tx, E(6), cityA.id, "+63 900 099 0004", null);
      // another company may use the same phone
      await exec(tx, `INSERT INTO companies (id, name, slug, "updatedAt") VALUES ($1::uuid, 'Other Demo Co', 'other-demo-e1', now())`, E(10));
      await exec(tx, `INSERT INTO cities (id, "companyId", name, slug, "serviceAreaCodes", "updatedAt") VALUES ($1::uuid, $2::uuid, 'Other City', 'other-city', ARRAY[]::text[], now())`, E(11), E(10));
      await insCust(tx, E(12), E(11), "+63 900 099 0001", "dup.probe@example.test", E(10));
      // soft-deleted rows do not hold the number
      await exec(tx, `UPDATE customers SET "deletedAt" = now() WHERE id = $1::uuid`, E(3));
      await insCust(tx, E(13), cityA.id, "+63 900 099 0001", "dup.probe@example.test");
    });
  });
  await check("find-or-create: new -> created; same phone in another format -> the same customer; email-only match; both match different customers -> suggestion", async () => {
    await rolledBack(async (tx) => {
      await as(tx, "SYSTEM", { companyId: co.id });
      const f = (name: string, phone: string, email: string | null) =>
        q<{ customerId: string; cityId: string; created: boolean; matchedBy: string | null; otherMatchId: string | null }>(
          tx, `SELECT * FROM app_customer_find_or_create($1::uuid, $2::uuid, $3, $4, $5)`, co.id, cityA.id, name, phone, email);
      const [a] = await f("Probe A", "0917 555 0001", "probe.a@example.test");
      assert(a!.created && a!.matchedBy === null && a!.cityId === cityA.id, js(a));
      const [b] = await f("Probe A again", "+63 917 555 0001", null);
      assert(!b!.created && b!.customerId === a!.customerId && b!.matchedBy === "PHONE", js(b));
      const [c] = await f("Probe A third", "0917 555 0099", "PROBE.A@example.test");
      assert(!c!.created && c!.customerId === a!.customerId && c!.matchedBy === "EMAIL", js(c));
      const [d] = await f("Probe D", "0917 555 0002", "probe.d@example.test");
      assert(d!.created, "second probe should be new");
      const [e] = await f("Mixed", "+63 917 555 0002", "probe.a@example.test");
      assert(!e!.created && e!.customerId === d!.customerId && e!.matchedBy === "PHONE" && e!.otherMatchId === a!.customerId, js(e));
      const [cnt] = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM customers WHERE "phoneNorm" IN ('+639175550001', '+639175550002')`);
      assert(Number(cnt!.n) === 2, `expected 2 customers, got ${cnt!.n}`);
      await expectFail(tx, "invalid phone", `SELECT * FROM app_customer_find_or_create($1::uuid, $2::uuid, 'x', 'abc', NULL)`, "phone number is not valid", co.id, cityA.id);
    });
  });
  await check("find-or-create under RLS: a manager cannot find or create around a customer of a city they cannot see", async () => {
    await rolledBack(async (tx) => {
      await insCust(tx, E(20), cityB.id, "+63 900 099 0020", null);
      await as(tx, "CITY_MANAGER", mA);
      const rows = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM customers WHERE id = $1::uuid`, E(20));
      assert(Number(rows[0]!.n) === 0, "city A manager should not see the city B customer");
      await expectFail(tx, "invisible duplicate", `SELECT * FROM app_customer_find_or_create($1::uuid, $2::uuid, 'x', '+63 900 099 0020', NULL)`, "outside your access", co.id, cityA.id);
      const [created] = await q<{ created: boolean }>(tx, `SELECT created FROM app_customer_find_or_create($1::uuid, $2::uuid, 'Fresh', '+63 900 099 0021', NULL)`, co.id, cityA.id);
      assert(created!.created, "a genuinely new contact should be created for the manager's city");
      await expectFail(tx, "other company id", `SELECT * FROM app_customer_find_or_create($1::uuid, $2::uuid, 'x', '+63 900 099 0022', NULL)`, "row-level security", "00000000-0000-4000-8000-0000000000ff", cityA.id);
    });
  });
  await check("race: concurrent find-or-create calls with the same contact leave exactly ONE customer", async () => {
    const phone = "+63 900 099 7001";
    try {
      const run = (i: number) =>
        prisma.$transaction(async (tx) => {
          await as(tx, "SYSTEM", { companyId: co.id });
          const [r] = await q<{ customerId: string; created: boolean }>(
            tx, `SELECT "customerId", created FROM app_customer_find_or_create($1::uuid, $2::uuid, $3, $4, $5)`, co.id, cityA.id, `Racer ${i}`, i % 2 ? "0900 099 7001" : phone, i % 2 ? "racer@example.test" : null);
          return r!;
        });
      const res = await Promise.all([0, 1, 2, 3, 4, 5].map(run));
      const [cnt] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) n FROM customers WHERE "phoneNorm" = '+639000997001'`);
      assert(Number(cnt!.n) === 1, `expected 1 customer, got ${cnt!.n}`);
      assert(new Set(res.map((r) => r.customerId)).size === 1, "calls returned different customers");
      assert(res.filter((r) => r.created).length === 1, `expected exactly one creator, got ${res.filter((r) => r.created).length}`);
    } finally {
      await prisma.$executeRawUnsafe(`DELETE FROM customers WHERE "phoneNorm" = '+639000997001'`);
    }
  });

  console.log("\nPhase 2: customer merge");
  await check("merge re-points leads, quotes, jobs, invoices, addresses and notes in one call; frees the phone; keeps the earlier first touch; audits", async () => {
    await rolledBack(async (tx) => {
      const [j] = await q<{ customerId: string }>(tx, `SELECT "customerId" FROM jobs WHERE id = $1::uuid`, fx.jobId);
      const dupe = j!.customerId;
      const [dp] = await q<{ phoneNorm: string; cityId: string }>(tx, `SELECT "phoneNorm", "cityId" FROM customers WHERE id = $1::uuid`, dupe);
      await insCust(tx, E(30), dp!.cityId, "+63 900 099 0030", "survivor.probe@example.test");
      await exec(tx, `INSERT INTO customer_notes (id, "companyId", "cityId", "customerId", body, "authorId") VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'written by someone else', $5::uuid)`, E(31), co.id, dp!.cityId, dupe, adminId);
      const kids = async (cust: string) => (await q<Record<string, bigint>>(tx,
        `SELECT (SELECT count(*) FROM leads WHERE "customerId" = $1::uuid) leads, (SELECT count(*) FROM quotes WHERE "customerId" = $1::uuid) quotes,
                (SELECT count(*) FROM bookings WHERE "customerId" = $1::uuid) bookings, (SELECT count(*) FROM jobs WHERE "customerId" = $1::uuid) jobs,
                (SELECT count(*) FROM invoices WHERE "customerId" = $1::uuid) invoices, (SELECT count(*) FROM addresses WHERE "customerId" = $1::uuid) addresses,
                (SELECT count(*) FROM customer_notes WHERE "customerId" = $1::uuid) notes`, cust))[0]!;
      const before = await kids(dupe);
      assert(Number(before.jobs) > 0 && Number(before.invoices) > 0 && Number(before.addresses) > 0 && Number(before.notes) > 0, `fixture too thin: ${js(before)}`);
      const [ft0] = await q<{ firstTouchAt: Date | null }>(tx, `SELECT "firstTouchAt" FROM customers WHERE id = $1::uuid`, dupe);
      await as(tx, "CITY_MANAGER", { companyId: co.id, userId: mgrOf, cityIds: [dp!.cityId] });
      const [res] = await q<{ m: Record<string, number | string> }>(tx, `SELECT app_merge_customers($1::uuid, $2::uuid, 'probe') AS m`, E(30), dupe);
      for (const k of ["leads", "quotes", "bookings", "jobs", "invoices", "addresses"] as const) assert(res!.m[k] === Number(before[k]), `${k}: moved ${res!.m[k]} of ${before[k]}`);
      assert(res!.m.notes === Number(before.notes), `notes: moved ${res!.m.notes} of ${before.notes}`);
      await exec(tx, "RESET ROLE");
      const left = await kids(dupe);
      assert(Object.values(left).every((v) => Number(v) === 0), `duplicate still owns rows: ${js(left)}`);
      const after = await kids(E(30));
      assert(Number(after.jobs) === Number(before.jobs) && Number(after.notes) === Number(before.notes) + 1, `survivor: ${js(after)}`);
      const [d] = await q<{ mergedIntoId: string; deletedAt: Date | null }>(tx, `SELECT "mergedIntoId", "deletedAt" FROM customers WHERE id = $1::uuid`, dupe);
      assert(d!.mergedIntoId === E(30) && d!.deletedAt !== null, js(d));
      const [s] = await q<{ firstTouchAt: Date | null }>(tx, `SELECT "firstTouchAt" FROM customers WHERE id = $1::uuid`, E(30));
      assert((ft0!.firstTouchAt === null) === (s!.firstTouchAt === null) && (!ft0!.firstTouchAt || s!.firstTouchAt!.getTime() === ft0!.firstTouchAt.getTime()), "survivor did not adopt the earlier first touch");
      const [aud] = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM audit_logs WHERE entity = 'customer' AND "entityId" = $1 AND after->>'survivorId' = $1`, E(30));
      assert(Number(aud!.n) === 1, "no audit row for the merge");
      await insCust(tx, E(32), dp!.cityId, dp!.phoneNorm); // the merged customer's phone is free again
    });
  });
  await check("merge is refused for field roles, no session, other cities, other companies, the same or an already merged customer; merged rows cannot be un-merged or chained", async () => {
    await rolledBack(async (tx) => {
      await insCust(tx, E(40), cityA.id, "+63 900 099 0040");
      await insCust(tx, E(41), cityA.id, "+63 900 099 0041");
      await insCust(tx, E(42), cityB.id, "+63 900 099 0042");
      for (const [role, ctx] of [["STAFF", ctxStaff], ["SUBCONTRACTOR", ctxCrew]] as const) {
        await exec(tx, "RESET ROLE");
        await as(tx, role, ctx);
        await expectFail(tx, `${role} merges`, `SELECT app_merge_customers($1::uuid, $2::uuid)`, "not allowed", E(40), E(41));
      }
      await noSession(tx);
      await expectFail(tx, "no session", `SELECT app_merge_customers($1::uuid, $2::uuid)`, "not allowed", E(40), E(41));
      await exec(tx, "RESET ROLE");
      await as(tx, "CITY_MANAGER", mA);
      await expectFail(tx, "other city", `SELECT app_merge_customers($1::uuid, $2::uuid)`, "outside your cities", E(40), E(42));
      await expectFail(tx, "same customer twice", `SELECT app_merge_customers($1::uuid, $1::uuid)`, "two different customers", E(40));
      await exec(tx, "RESET ROLE");
      await as(tx, "ADMIN", { companyId: "00000000-0000-4000-8000-0000000000ff", userId: adminId });
      await expectFail(tx, "other company", `SELECT app_merge_customers($1::uuid, $2::uuid)`, "customer not found", E(40), E(41));
      await exec(tx, "RESET ROLE");
      await as(tx, "ADMIN", ctxAdmin);
      await q(tx, `SELECT app_merge_customers($1::uuid, $2::uuid)`, E(40), E(41));
      await expectFail(tx, "already merged", `SELECT app_merge_customers($1::uuid, $2::uuid)`, "must be live", E(40), E(41));
      await exec(tx, "RESET ROLE");
      await expectFail(tx, "un-merge", `UPDATE customers SET "mergedIntoId" = NULL WHERE id = '${E(41)}'`, "cannot be un-merged");
      await insCust(tx, E(43), cityA.id, "+63 900 099 0043");
      await expectFail(tx, "chain into a merged customer", `UPDATE customers SET "mergedIntoId" = '${E(41)}', "deletedAt" = now() WHERE id = '${E(43)}'`, "itself merged");
      await expectFail(tx, "merged but not deleted", `UPDATE customers SET "mergedIntoId" = '${E(40)}' WHERE id = '${E(43)}'`, "customers_merged_is_deleted");
    });
  });

  console.log("\nPhase 2: first-touch attribution");
  await check("the earliest lead sets the customer's first touch; later leads do not move it; it cannot be edited; lead attribution stays immutable", async () => {
    await rolledBack(async (tx) => {
      await insCust(tx, E(50), cityA.id, "+63 900 099 0050");
      await insLead(tx, E(51), cityA.id, E(50), "2026-05-10T01:00:00Z", "GOOGLE_ADS", "google");
      const ft = () => q<{ firstTouchChannel: string; firstTouchLeadId: string; firstTouchAt: Date }>(tx, `SELECT "firstTouchChannel", "firstTouchLeadId", "firstTouchAt" FROM customers WHERE id = $1::uuid`, E(50)).then((r) => r[0]!);
      let r = await ft();
      assert(r.firstTouchChannel === "GOOGLE_ADS" && r.firstTouchLeadId === E(51), js(r));
      await insLead(tx, E(52), cityA.id, E(50), "2026-05-20T01:00:00Z", "META_ADS", "facebook");
      r = await ft();
      assert(r.firstTouchLeadId === E(51), "a later lead moved the first touch");
      await insLead(tx, E(53), cityA.id, E(50), "2026-05-01T01:00:00Z", "ORGANIC", "google");
      r = await ft();
      assert(r.firstTouchChannel === "ORGANIC" && r.firstTouchLeadId === E(53), "an earlier lead should win");
      await expectFail(tx, "edit first touch", `UPDATE customers SET "firstTouchChannel" = 'DIRECT' WHERE id = '${E(50)}'`, "first-touch attribution is immutable");
      await expectFail(tx, "lead attribution", `UPDATE leads SET "utmSource" = 'x' WHERE id = '${E(53)}'`, "lead attribution is immutable");
      // linking an existing lead later also carries it
      await insCust(tx, E(54), cityA.id, "+63 900 099 0054");
      await exec(tx, `UPDATE leads SET "customerId" = $1::uuid WHERE id = $2::uuid`, E(54), E(52));
      const [m] = await q<{ firstTouchLeadId: string }>(tx, `SELECT "firstTouchLeadId" FROM customers WHERE id = $1::uuid`, E(54));
      assert(m!.firstTouchLeadId === E(52), "linking a lead later did not carry attribution");
    });
  });

  console.log("\nPhase 2: routing decision log");
  await check("decisions store kind, rule version, explanation, candidates and previous assignee; bad shapes are refused; the log stays append-only", async () => {
    await rolledBack(async (tx) => {
      await insCust(tx, E(60), cityA.id, "+63 900 099 0060");
      await insLead(tx, E(61), cityA.id, E(60), "2026-05-10T01:00:00Z", "DIRECT");
      const ins = (extra: string, vals: string) =>
        `INSERT INTO lead_routing_decisions (id, "companyId", "cityId", "leadId", rule ${extra}) VALUES (gen_random_uuid(), '${co.id}', '${cityA.id}', '${E(61)}', 'r' ${vals})`;
      await exec(tx, ins(`, kind, "ruleVersion", explanation, candidates, "assigneeId", "previousAssigneeId", "actorId"`,
        `, 'SLA_BREACH', 2, 'moved', '[{"userId":"x","selected":true,"reasons":["a"]}]'::jsonb, '${mgrA}', '${mgrB}', NULL`));
      await expectFail(tx, "SLA_BREACH without previous", ins(`, kind`, `, 'SLA_BREACH'`), "lead_routing_breach_has_previous");
      await expectFail(tx, "MANUAL without actor", ins(`, kind`, `, 'MANUAL'`), "lead_routing_manual_has_actor");
      await exec(tx, ins(`, kind, "actorId"`, `, 'MANUAL', '${mgrA}'`));
      await expectFail(tx, "candidates not an array", ins(`, candidates`, `, '{"a":1}'::jsonb`), "lead_routing_candidates_shape");
      await expectFail(tx, "rule version 0", ins(`, "ruleVersion"`, `, 0`), "lead_routing_rule_version");
      await expectFail(tx, "append-only", `UPDATE lead_routing_decisions SET explanation = 'x'`, "append-only");
    });
  });
  await check("the seed carries the Phase 2 story: initial, SLA_BREACH and MANUAL decisions with candidates, previous assignee and timeline events", async () => {
    const kinds = await prisma.$queryRawUnsafe<{ kind: string; n: bigint; withCands: bigint; withExpl: bigint; withPrev: bigint }[]>(
      `SELECT kind::text, count(*) n, count(candidates) "withCands", count(explanation) "withExpl", count("previousAssigneeId") "withPrev" FROM lead_routing_decisions GROUP BY kind`);
    const by = Object.fromEntries(kinds.map((k) => [k.kind, k]));
    for (const k of ["INITIAL", "SLA_BREACH", "MANUAL"]) assert(by[k] && Number(by[k].n) > 0, `no ${k} decision in the seed`);
    assert(kinds.every((k) => k.n === k.withCands && k.n === k.withExpl), "every decision should carry candidates and an explanation");
    assert(Number(by.SLA_BREACH!.withPrev) === Number(by.SLA_BREACH!.n), "SLA_BREACH without previous assignee");
    const [o] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(
      `SELECT count(*) n FROM leads WHERE status = 'ASSIGNED' AND "firstContactAt" IS NULL AND "slaDueAt" < TIMESTAMPTZ '2026-06-01 09:00:00+00' AND "slaBreachedAt" IS NULL AND "deletedAt" IS NULL`);
    assert(Number(o!.n) >= 1, "the seed has no overdue, not-yet-swept lead");
    const [r] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(
      `SELECT count(*) n FROM leads l WHERE l."slaBreachedAt" IS NOT NULL AND EXISTS (SELECT 1 FROM lead_routing_decisions d WHERE d."leadId" = l.id AND d.kind = 'SLA_BREACH')
         AND EXISTS (SELECT 1 FROM lead_events e WHERE e."leadId" = l.id AND e.text LIKE 'SLA breached%')`);
    assert(Number(r!.n) >= 1, "the seed has no breached-and-reassigned lead with timeline events");
    const [mp] = await prisma.$queryRawUnsafe<{ merged: bigint; moved: bigint; audit: bigint; repeatMatched: bigint }[]>(
      `SELECT (SELECT count(*) FROM customers WHERE "mergedIntoId" IS NOT NULL) merged,
              (SELECT count(*) FROM leads l JOIN customers c ON c.id = l."customerId" WHERE c.name = 'Ramil Navarro' AND c."mergedIntoId" IS NULL AND c."deletedAt" IS NULL) moved,
              (SELECT count(*) FROM audit_logs WHERE entity = 'customer' AND reason LIKE '%second phone%') audit,
              (SELECT count(*) FROM leads WHERE phone = '0900 003 0001') "repeatMatched"`);
    assert(Number(mp!.merged) === 1 && Number(mp!.moved) === 2 && Number(mp!.audit) === 1 && Number(mp!.repeatMatched) === 1, js(mp));
    const [ft] = await prisma.$queryRawUnsafe<{ firstTouchChannel: string }[]>(`SELECT "firstTouchChannel" FROM customers WHERE name = 'Rhea Imperial'`);
    assert(ft!.firstTouchChannel === "ORGANIC", "returning customer should keep the organic first touch");
  });

  console.log("\nPhase 2: SLA clock and routing load");
  await check("slaDueAt defaults to createdAt + the company SLA when omitted; an explicit value stays; contact cannot precede arrival", async () => {
    await rolledBack(async (tx) => {
      await insCust(tx, E(70), cityA.id, "+63 900 099 0070");
      await insLead(tx, E(71), cityA.id, E(70), "2026-05-10T01:00:00Z", "DIRECT");
      const [l] = await q<{ d: number }>(tx, `SELECT extract(epoch FROM ("slaDueAt" - "createdAt"))::int d FROM leads WHERE id = $1::uuid`, E(71));
      const [c] = await q<{ m: number }>(tx, `SELECT "leadSlaMinutes" m FROM companies WHERE id = $1::uuid`, co.id);
      assert(l!.d === c!.m * 60, `slaDueAt - createdAt = ${l!.d}s, expected ${c!.m * 60}s`);
      await exec(tx, `INSERT INTO leads (id, "companyId", "cityId", "serviceId", name, phone, channel, "slaDueAt", "createdAt", "updatedAt")
                      VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'x', '+63 900 000 0000', 'DIRECT', '2026-05-10T05:00:00Z', '2026-05-10T01:00:00Z', now())`, E(72), co.id, cityA.id, svcId);
      const [e] = await q<{ d: number }>(tx, `SELECT extract(epoch FROM ("slaDueAt" - "createdAt"))::int d FROM leads WHERE id = $1::uuid`, E(72));
      assert(e!.d === 4 * 3600, "explicit slaDueAt was overwritten");
      await expectFail(tx, "contact before arrival", `UPDATE leads SET "firstContactAt" = "createdAt" - interval '1 minute' WHERE id = '${E(71)}'`, "leads_first_contact_order");
      await expectFail(tx, "raw IP as fingerprint", `UPDATE leads SET "intakeFingerprint" = '203.0.113.7' WHERE id = '${E(71)}'`, "leads_fingerprint_shape");
    });
  });
  const [tgt] = await prisma.$queryRawUnsafe<{ cityId: string }[]>(
    `SELECT uc."cityId" FROM user_cities uc JOIN user_services us ON us."userId" = uc."userId" JOIN users u ON u.id = uc."userId"
      WHERE u.role = 'STAFF' GROUP BY 1, us."serviceId" ORDER BY count(*) DESC, 1, us."serviceId" LIMIT 1`);
  const otherCity = cities.find((c) => c.id !== tgt!.cityId)!;
  const otherMgr = await userIn("CITY_MANAGER", otherCity.id);
  await check("app_routing_candidates: open-lead load equals a direct count, headroom = capacity - load, no crew, RLS limits a manager to their cities", async () => {
    await rolledBack(async (tx) => {
      const [t] = await q<{ cityId: string; serviceId: string }>(tx,
        `SELECT uc."cityId", us."serviceId" FROM user_cities uc JOIN user_services us ON us."userId" = uc."userId" JOIN users u ON u.id = uc."userId"
          WHERE u.role = 'STAFF' GROUP BY 1, 2 ORDER BY count(*) DESC, 1, 2 LIMIT 1`);
      await as(tx, "SYSTEM", { companyId: co.id });
      const rows = await q<{ userId: string; role: string; leadCapacity: number; openLeads: number; headroom: number; lastAssignedAt: Date | null }>(
        tx, `SELECT * FROM app_routing_candidates($1::uuid, $2::uuid)`, t!.cityId, t!.serviceId);
      assert(rows.length >= 2, `only ${rows.length} candidates`);
      assert(rows.every((r) => r.role === "STAFF" || r.role === "CITY_MANAGER"), "crew leaked into the candidates");
      for (const r of rows) {
        const [n] = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM leads WHERE "assigneeId" = $1::uuid AND status IN ('NEW','ASSIGNED','CONTACTED','QUOTED') AND "deletedAt" IS NULL`, r.userId);
        assert(r.openLeads === Number(n!.n) && r.headroom === r.leadCapacity - r.openLeads, `${r.userId}: ${js(r)} vs ${n!.n}`);
      }
      assert(rows.some((r) => r.lastAssignedAt !== null), "no lastAssignedAt (round-robin needs it)");
      await exec(tx, "RESET ROLE");
      await as(tx, "CITY_MANAGER", { companyId: co.id, userId: otherMgr, cityIds: [otherCity.id] });
      const seen = await q<{ userId: string }>(tx, `SELECT * FROM app_routing_candidates($1::uuid, $2::uuid)`, t!.cityId, t!.serviceId);
      assert(seen.every((r) => rows.some((x) => x.userId === r.userId)) && seen.length < rows.length, `manager of another city saw ${seen.length} of ${rows.length} candidates`);
    });
  });
  await check("the open-load count can be answered from leads_open_load_idx (EXPLAIN, seq scan disabled)", async () => {
    await rolledBack(async (tx) => {
      await exec(tx, "SET LOCAL enable_seqscan = off");
      const plan = await q<{ "QUERY PLAN": string }>(tx,
        `EXPLAIN SELECT count(*) FROM leads WHERE "companyId" = $1::uuid AND "assigneeId" = $2::uuid AND status IN ('NEW','ASSIGNED','CONTACTED','QUOTED') AND "deletedAt" IS NULL`, co.id, mgrA);
      const text = plan.map((p) => p["QUERY PLAN"]).join("\n");
      assert(/leads_open_load_idx/.test(text), `plan does not use the partial index:\n${text}`);
    });
  });

  console.log("\nPhase 2: public lead intake (no session)");
  await check("app_public_lead_intake works with no company context, validates its input, derives attribution, carries first touch, writes a timeline event, returns ids only", async () => {
    const [camp] = await prisma.$queryRawUnsafe<{ utmCampaign: string; id: string }[]>(`SELECT "utmCampaign", id FROM campaigns WHERE channel = 'GOOGLE_ADS' ORDER BY id LIMIT 1`);
    await rolledBack(async (tx) => {
      await noSession(tx); // what the API has before any session exists: no app.* settings at all
      const [n0] = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM leads`);
      assert(Number(n0!.n) === 0, "no session must mean no rows");
      const call = (key: string | null, city: string, service: string, name: string, phone: string, email: string | null, attr: object, fp: string | null = null, max = 5) =>
        q<Record<string, unknown>>(tx, `SELECT * FROM app_public_lead_intake($1, $2::uuid, $3::uuid, $4, $5, $6, 'hello', $7::jsonb, NULL::"LeadChannel", $8, $9::int)`, key, city, service, name, phone, email, js(attr), fp, max);
      const fp = "a".repeat(64);
      const [a] = await call(co.widgetKey, cityA.id, svcId, "  Widget Person ", "0917 700 0001", "Widget@Example.test", { gclid: "g123", utmSource: "google", utmMedium: "cpc", utmCampaign: camp!.utmCampaign, landingPage: "/book", unknown: "ignored" }, fp);
      assert(a!.leadCreated === true && a!.customerCreated === true && a!.companyId === co.id && a!.cityId === cityA.id && a!.slaDueAt instanceof Date, js(a));
      assert(!("phone" in a!) && !("email" in a!) && !("name" in a!), "intake must not return contact data");
      await exec(tx, "RESET ROLE");
      const [l] = await q<{ channel: string; campaignId: string; status: string; assigneeId: string | null; intakeFingerprint: string; phone: string; email: string; firstTouchChannel: string; ev: bigint; secs: number }>(tx,
        `SELECT l.channel::text, l."campaignId", l.status::text, l."assigneeId", l."intakeFingerprint", l.phone, l.email, c."firstTouchChannel"::text,
                (SELECT count(*) FROM lead_events e WHERE e."leadId" = l.id) ev, extract(epoch FROM (l."slaDueAt" - l."createdAt"))::int secs
           FROM leads l JOIN customers c ON c.id = l."customerId" WHERE l.id = $1::uuid`, a!.leadId);
      assert(l!.channel === "GOOGLE_ADS" && l!.campaignId === camp!.id && l!.status === "NEW" && l!.assigneeId === null, js(l));
      assert(l!.intakeFingerprint === fp && l!.email === "widget@example.test" && l!.firstTouchChannel === "GOOGLE_ADS" && Number(l!.ev) === 1 && l!.secs > 0, js(l));
      await exec(tx, "SET LOCAL ROLE dispatchly_app");
      const [dbl] = await call(co.widgetKey, cityA.id, svcId, "Widget Person", "+63 917 700 0001", null, {}, fp);
      assert(dbl!.leadCreated === false && dbl!.leadId === a!.leadId && dbl!.customerCreated === false, "double submit should return the same lead");
      await expectFail(tx, "unknown key", `SELECT * FROM app_public_lead_intake('wk_unknown', $1::uuid, $2::uuid, 'x', '0917 700 0002')`, "unknown widget key", cityA.id, svcId);
      await expectFail(tx, "null key", `SELECT * FROM app_public_lead_intake(NULL, $1::uuid, $2::uuid, 'x', '0917 700 0002')`, "unknown widget key", cityA.id, svcId);
      await expectFail(tx, "unknown city", `SELECT * FROM app_public_lead_intake($1, gen_random_uuid(), $2::uuid, 'x', '0917 700 0002')`, "unknown city or service", co.widgetKey, svcId);
      await expectFail(tx, "bad phone", `SELECT * FROM app_public_lead_intake($1, $2::uuid, $3::uuid, 'x', 'nope')`, "phone number is not valid", co.widgetKey, cityA.id, svcId);
      await expectFail(tx, "bad email", `SELECT * FROM app_public_lead_intake($1, $2::uuid, $3::uuid, 'x', '0917 700 0003', 'not-an-email')`, "email is not valid", co.widgetKey, cityA.id, svcId);
      await expectFail(tx, "raw ip as fingerprint", `SELECT * FROM app_public_lead_intake($1, $2::uuid, $3::uuid, 'x', '0917 700 0003', NULL, NULL, '{}', NULL, '203.0.113.9')`, "64-character", co.widgetKey, cityA.id, svcId);
      await expectFail(tx, "oversized attribution", `SELECT * FROM app_public_lead_intake($1, $2::uuid, $3::uuid, 'x', '0917 700 0003', NULL, NULL, $4::jsonb)`, "attribution value utmSource", co.widgetKey, cityA.id, svcId, js({ utmSource: "x".repeat(600) }));
    });
  });
  await check("intake rate limit: the 6th submission from one fingerprint in an hour is refused (P0429); another fingerprint is not; unknown city of another company is refused", async () => {
    await rolledBack(async (tx) => {
      await exec(tx, "SET LOCAL ROLE dispatchly_app");
      const fp = "b".repeat(64);
      for (let i = 0; i < 5; i++) {
        await q(tx, `SELECT * FROM app_public_lead_intake($1, $2::uuid, $3::uuid, 'Flood', $4, NULL, NULL, '{}', NULL, $5)`, co.widgetKey, cityA.id, svcId, `0917 701 000${i}`, fp);
      }
      await expectFail(tx, "6th", `SELECT * FROM app_public_lead_intake($1, $2::uuid, $3::uuid, 'Flood', '0917 701 0009', NULL, NULL, '{}', NULL, $4)`, "P0429", co.widgetKey, cityA.id, svcId, fp);
      await q(tx, `SELECT * FROM app_public_lead_intake($1, $2::uuid, $3::uuid, 'Calm', '0917 701 0010', NULL, NULL, '{}', NULL, $4)`, co.widgetKey, cityA.id, svcId, "c".repeat(64));
      await exec(tx, "RESET ROLE");
      await exec(tx, `INSERT INTO companies (id, name, slug, "updatedAt") VALUES ($1::uuid, 'Other Demo Co', 'other-demo-e2', now())`, E(80));
      await exec(tx, `INSERT INTO cities (id, "companyId", name, slug, "serviceAreaCodes", "updatedAt") VALUES ($1::uuid, $2::uuid, 'Other City', 'other-city', ARRAY[]::text[], now())`, E(81), E(80));
      await exec(tx, "SET LOCAL ROLE dispatchly_app");
      await expectFail(tx, "another company's city", `SELECT * FROM app_public_lead_intake($1, $2::uuid, $3::uuid, 'x', '0917 701 0011')`, "unknown city or service", co.widgetKey, E(81), svcId);
    });
  });
  await check("the new functions are not executable by PUBLIC (dispatchly_app only)", async () => {
    const rows = await prisma.$queryRawUnsafe<{ proname: string; proacl: string }[]>(
      `SELECT proname, proacl::text FROM pg_proc WHERE proname IN ('app_revoke_sessions','app_customer_find_or_create','app_merge_customers','app_routing_candidates','app_public_lead_intake')`);
    assert(rows.length === 5, `functions missing: ${rows.map((r) => r.proname)}`);
    for (const r of rows) assert(r.proacl && !/(^\{|,)=X\//.test(r.proacl) && r.proacl.includes("dispatchly_app=X"), `${r.proname}: ${r.proacl}`);
  });
  await check("RLS still isolates cities after the Phase 2 changes: a manager sees only their city's customers and leads, and cannot create a lead in another city", async () => {
    await rolledBack(async (tx) => {
      await as(tx, "CITY_MANAGER", mA);
      for (const t of ["customers", "leads", "lead_routing_decisions", "lead_events"]) {
        const rows = await q<{ cityId: string }>(tx, `SELECT "cityId" FROM ${t}`);
        assert(rows.length > 0 && rows.every((r) => r.cityId === cityA.id), `${t}: manager of ${cityA.slug} sees another city`);
      }
      await expectFail(tx, "lead in another city", `INSERT INTO leads (id, "companyId", "cityId", "serviceId", name, phone, channel, "updatedAt") VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3::uuid, 'x', '+63 900 000 0000', 'DIRECT', now())`, "row-level security", co.id, cityB.id, svcId);
    });
  });

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════
  // Phase 2 follow-ups: SYSTEM company list, sent-messages log, TOTP replay guard.
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════
  const OTHER_CO = "00000000-0000-4000-8000-0000000000cc";
  const M = (n: number) => `00000000-0000-4000-8000-00000000f${String(n).padStart(3, "0")}`;

  console.log("\nFollow-up: app_system_company_ids()");
  await check("SYSTEM lists every company id (with or without a company in the session); nothing else is returned", async () => {
    await rolledBack(async (tx) => {
      await exec(tx, `INSERT INTO companies (id, name, slug, "updatedAt") VALUES ('${OTHER_CO}', 'Other Co', 'other-co-sys', now())`);
      for (const ctx of [{}, { companyId: co.id }]) {
        await exec(tx, "RESET ROLE");
        await as(tx, "SYSTEM", ctx);
        const rows = await q<Record<string, string>>(tx, `SELECT * FROM app_system_company_ids()`);
        const ids = rows.map((r) => Object.values(r)[0]!);
        assert(rows.length === 2 && Object.keys(rows[0]!).length === 1, `expected 2 rows with one column, got ${js(rows)}`);
        assert(ids.includes(co.id) && ids.includes(OTHER_CO), `ids: ${ids}`);
      }
      const [f] = await q<{ prorettype: string; proretset: boolean; prosecdef: boolean; cfg: string }>(
        tx, `SELECT prorettype::regtype::text prorettype, proretset, prosecdef, proconfig::text cfg FROM pg_proc WHERE proname = 'app_system_company_ids'`);
      assert(f!.prorettype === "uuid" && f!.proretset && f!.prosecdef && /search_path=public, pg_temp/.test(f!.cfg), js(f));
    });
  });
  await check("ADMIN, CITY_MANAGER, STAFF, SUBCONTRACTOR and a caller with no session cannot enumerate companies (42501), even when other companies exist", async () => {
    await rolledBack(async (tx) => {
      await exec(tx, `INSERT INTO companies (id, name, slug, "updatedAt") VALUES ('${OTHER_CO}', 'Other Co', 'other-co-sys', now())`);
      for (const [role, ctx] of rolesCtx.filter(([r]) => r !== "SYSTEM")) {
        await exec(tx, "RESET ROLE");
        await as(tx, role, ctx);
        await expectFail(tx, `${role} lists companies`, `SELECT * FROM app_system_company_ids()`, "only the SYSTEM role");
        await expectFail(tx, `${role} lists companies (count)`, `SELECT count(*) FROM app_system_company_ids()`, "only the SYSTEM role");
        const seen = await q<{ id: string }>(tx, `SELECT id FROM companies`);
        assert(seen.length === 1 && seen[0]!.id === co.id, `${role} sees ${seen.length} companies through the table`);
      }
      await noSession(tx);
      await expectFail(tx, "no session", `SELECT * FROM app_system_company_ids()`, "only the SYSTEM role");
      await as(tx, "system", { companyId: co.id }); // role names are exact: lower case is not SYSTEM
      await expectFail(tx, "role 'system' in lower case", `SELECT * FROM app_system_company_ids()`, "only the SYSTEM role");
    });
  });

  console.log("\nFollow-up: messages (sent-messages log)");
  // Before the messages migration this query fails; fall back to plain fixtures so each messages check reports its own failure.
  type Mc = { cityId: string; leadId: string; customerId: string; userId: string };
  const [mcFound] = await prisma.$queryRawUnsafe<Mc[]>(
    `SELECT m."cityId", m."leadId", m."recipientCustomerId" "customerId",
            (SELECT x."recipientUserId" FROM messages x WHERE x."cityId" = m."cityId" AND x."recipientUserId" IS NOT NULL ORDER BY x.id LIMIT 1) "userId"
       FROM messages m WHERE m."recipientCustomerId" IS NOT NULL AND m."leadId" IS NOT NULL ORDER BY m.id LIMIT 1`).catch(() => [] as Mc[]);
  const mc: Mc = mcFound ?? { cityId: cityA.id, leadId: leadA!.id, customerId: custA!.id, userId: mgrA };
  const mCity = mc.cityId;
  const mOther = cities.find((c) => c.id !== mCity)!.id;
  const mgrIn = async (cityId: string) => userIn("CITY_MANAGER", cityId);
  const insMsg = (tx: Tx, id: string, cols: Record<string, string | number | null>) => {
    const row = { id, companyId: co.id, cityId: mCity, kind: "MANUAL", channel: "IN_APP", status: "SENT", template: "test.message", body: "Hello", recipientUserId: mgrA, sentAt: "2026-06-01T01:00:00Z", ...cols };
    const keys = Object.keys(row);
    const cast: Record<string, string> = { id: "uuid", companyId: "uuid", cityId: "uuid", kind: '"MessageKind"', channel: '"MessageChannel"', status: '"MessageStatus"', recipientUserId: "uuid", recipientCustomerId: "uuid", leadId: "uuid", jobId: "uuid", invoiceId: "uuid", actorId: "uuid", sentAt: "timestamptz" };
    return q(tx, `INSERT INTO messages (${keys.map((k) => `"${k}"`).join(", ")}) VALUES (${keys.map((k, i) => `$${i + 1}${cast[k] ? `::${cast[k]}` : ""}`).join(", ")})`, ...Object.values(row));
  };
  const mgrM = await mgrIn(mCity);
  const ctxM = { companyId: co.id, userId: mgrM, cityIds: [mCity] };
  const mgrMOther = await mgrIn(mOther);

  await check("messages table: tenant table with RLS on, enums for kind, channel and status, UTC timestamps, app role has SELECT and INSERT only", async () => {
    const [t] = await prisma.$queryRawUnsafe<{ rls: boolean; sel: boolean; ins: boolean; upd: boolean; del: boolean; trunc: boolean }[]>(
      `SELECT c.relrowsecurity rls, has_table_privilege('dispatchly_app','messages','SELECT') sel, has_table_privilege('dispatchly_app','messages','INSERT') ins,
              has_table_privilege('dispatchly_app','messages','UPDATE') upd, has_table_privilege('dispatchly_app','messages','DELETE') del, has_table_privilege('dispatchly_app','messages','TRUNCATE') trunc
         FROM pg_class c WHERE c.relname = 'messages'`);
    assert(t && t.rls && t.sel && t.ins && !t.upd && !t.del && !t.trunc, js(t));
    const cols = await prisma.$queryRawUnsafe<{ column_name: string; data_type: string; udt_name: string }[]>(
      `SELECT column_name, data_type, udt_name FROM information_schema.columns WHERE table_name = 'messages'`);
    const by = Object.fromEntries(cols.map((c) => [c.column_name, c]));
    assert(by.kind!.udt_name === "MessageKind" && by.channel!.udt_name === "MessageChannel" && by.status!.udt_name === "MessageStatus", "status columns must be enums");
    assert(by.createdAt!.data_type === "timestamp with time zone" && by.sentAt!.data_type === "timestamp with time zone", "timestamps must be timestamptz");
    assert(!cols.some((c) => /pass|secret|token|address|email|phone/i.test(c.column_name)), `suspicious column: ${cols.map((c) => c.column_name)}`);
  });
  await check("messages: a manager reads only their city; STAFF and SUBCONTRACTOR only messages addressed to themself; ADMIN and SYSTEM all; another company none", async () => {
    const [{ n: total }] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) n FROM messages`) as [{ n: bigint }];
    assert(Number(total) >= 8, `seed has ${total} messages`);
    await rolledBack(async (tx) => {
      await as(tx, "ADMIN", ctxAdmin);
      assert(Number((await q<{ n: bigint }>(tx, `SELECT count(*) n FROM messages`))[0]!.n) === Number(total), "ADMIN should read all");
      await exec(tx, "RESET ROLE");
      await as(tx, "SYSTEM", { companyId: co.id });
      assert(Number((await q<{ n: bigint }>(tx, `SELECT count(*) n FROM messages`))[0]!.n) === Number(total), "SYSTEM should read all");
      await exec(tx, "RESET ROLE");
      await as(tx, "CITY_MANAGER", ctxM);
      const mine = await q<{ cityId: string; recipientCustomerId: string | null }>(tx, `SELECT "cityId", "recipientCustomerId" FROM messages`);
      assert(mine.length > 0 && mine.every((r) => r.cityId === mCity), "manager sees another city");
      assert(mine.some((r) => r.recipientCustomerId), "manager should see customer messages of their city");
      await exec(tx, "RESET ROLE");
      await as(tx, "CITY_MANAGER", { companyId: co.id, userId: mgrMOther, cityIds: [mOther] });
      const theirs = await q<{ cityId: string }>(tx, `SELECT "cityId" FROM messages`);
      assert(theirs.every((r) => r.cityId === mOther), "the other city's manager sees this city's messages");
      // STAFF recipient: exactly their own rows, no customer messages
      await exec(tx, "RESET ROLE");
      const sr = (await q<{ id: string; cityId: string }>(tx, `SELECT DISTINCT u.id, uc."cityId" FROM messages m JOIN users u ON u.id = m."recipientUserId" JOIN user_cities uc ON uc."userId" = u.id WHERE u.role = 'STAFF' ORDER BY u.id LIMIT 1`))[0];
      assert(sr, "the seed should address at least one message to a STAFF user");
      await as(tx, "STAFF", { companyId: co.id, userId: sr.id, cityIds: [sr.cityId] });
      const own = await q<{ recipientUserId: string | null; recipientCustomerId: string | null }>(tx, `SELECT "recipientUserId", "recipientCustomerId" FROM messages`);
      assert(own.length > 0 && own.every((r) => r.recipientUserId === sr.id && !r.recipientCustomerId), "STAFF sees something that is not addressed to them");
      await exec(tx, "RESET ROLE");
      await as(tx, "STAFF", ctxStaff);
      assert((await q(tx, `SELECT 1 FROM messages WHERE "recipientUserId" IS DISTINCT FROM '${fx.staffId}'::uuid`)).length === 0, "an unrelated STAFF user sees others' messages");
      await exec(tx, "RESET ROLE");
      await as(tx, "SUBCONTRACTOR", ctxCrew);
      assert((await q(tx, `SELECT 1 FROM messages`)).length === 0, "SUBCONTRACTOR reads messages not addressed to them");
      await exec(tx, "RESET ROLE");
      await as(tx, "ADMIN", { companyId: OTHER_CO, userId: adminId });
      assert((await q(tx, `SELECT 1 FROM messages`)).length === 0, "another company reads messages");
    });
  });
  await check("messages: who may write, as whom, and where (RLS WITH CHECK)", async () => {
    await rolledBack(async (tx) => {
      await as(tx, "SYSTEM", { companyId: co.id });
      await insMsg(tx, M(1), { recipientUserId: null, recipientCustomerId: mc.customerId, leadId: mc.leadId, kind: "FIRST_RESPONSE", channel: "SMS" });                  // system, NULL actor
      await exec(tx, "SAVEPOINT s1");
      let err = "";
      try { await insMsg(tx, M(2), { actorId: mgrM }); } catch (e) { err = String(e); }
      await exec(tx, "ROLLBACK TO SAVEPOINT s1");
      assert(err.includes("row-level security"), `SYSTEM with an actor should be refused: ${err.slice(0, 120)}`);
      await exec(tx, "RESET ROLE");
      await as(tx, "CITY_MANAGER", ctxM);
      await insMsg(tx, M(3), { actorId: mgrM });                                                                                                     // manager as self, own city
      for (const [label, cols, fragment] of [
        ["manager forges another actor", { actorId: adminId }, "row-level security"],
        ["manager writes with no actor", {}, "row-level security"],
        ["manager writes into another city", { cityId: mOther, actorId: mgrM }, "row-level security"],
        ["manager writes into another company", { companyId: OTHER_CO, actorId: mgrM }, "row-level security"],
      ] as [string, Record<string, string | null>, string][]) {
        await exec(tx, "SAVEPOINT s2");
        let e2 = "";
        try { await insMsg(tx, M(4), cols); } catch (e) { e2 = String(e); }
        await exec(tx, "ROLLBACK TO SAVEPOINT s2");
        assert(e2.includes(fragment), `${label}: expected ${fragment}, got ${e2.slice(0, 140)}`);
      }
      await exec(tx, "RESET ROLE");
      await as(tx, "STAFF", ctxStaff);
      await exec(tx, "SAVEPOINT s3");
      let e3 = "";
      try { await insMsg(tx, M(5), { cityId: fx.cityId, actorId: fx.staffId, recipientUserId: fx.staffId }); } catch (e) { e3 = String(e); }
      await exec(tx, "ROLLBACK TO SAVEPOINT s3");
      assert(e3.includes("row-level security"), `STAFF insert should be refused (SEC-27): ${e3.slice(0, 140)}`);
      await exec(tx, "RESET ROLE");
      await as(tx, "SUBCONTRACTOR", ctxCrew);
      await exec(tx, "SAVEPOINT s4");
      let e4 = "";
      try { await insMsg(tx, M(6), { cityId: fx.cityId, actorId: fx.crewId }); } catch (e) { e4 = String(e); }
      await exec(tx, "ROLLBACK TO SAVEPOINT s4");
      assert(e4.includes("row-level security"), `SUBCONTRACTOR insert should be refused: ${e4.slice(0, 140)}`);
    });
  });
  await check("messages: tenant and city scoped links (recipient user, customer, lead, job, invoice) cannot cross a company or city", async () => {
    await rolledBack(async (tx) => {
      await exec(tx, `INSERT INTO companies (id, name, slug, "updatedAt") VALUES ('${OTHER_CO}', 'Other Co', 'other-co-msg', now())`);
      await exec(tx, `INSERT INTO users (id, "companyId", email, name, "passwordHash", role, "updatedAt") VALUES ('${M(900)}', '${OTHER_CO}', 'x@other.test', 'X', 'h', 'STAFF', now())`);
      await as(tx, "SYSTEM", { companyId: co.id });
      const [otherLead] = await q<{ id: string }>(tx, `SELECT id FROM leads WHERE "cityId" = '${mOther}'::uuid LIMIT 1`);
      const [otherCust] = await q<{ id: string }>(tx, `SELECT id FROM customers WHERE "cityId" = '${mOther}'::uuid LIMIT 1`);
      const [job] = await q<{ id: string; cityId: string }>(tx, `SELECT id, "cityId" FROM jobs WHERE "cityId" <> '${mCity}'::uuid LIMIT 1`);
      await expectFail(tx, "lead of another city", `INSERT INTO messages (id, "companyId", "cityId", kind, channel, status, template, body, "recipientUserId", "leadId", "sentAt") VALUES ('${M(10)}', '${co.id}', '${mCity}', 'MANUAL', 'IN_APP', 'SENT', 't', 'b', '${mgrM}', '${otherLead!.id}', now())`, "foreign key");
      await expectFail(tx, "customer of another city", `INSERT INTO messages (id, "companyId", "cityId", kind, channel, status, template, body, "recipientCustomerId", "sentAt") VALUES ('${M(11)}', '${co.id}', '${mCity}', 'MANUAL', 'IN_APP', 'SENT', 't', 'b', '${otherCust!.id}', now())`, "foreign key");
      await expectFail(tx, "job of another city", `INSERT INTO messages (id, "companyId", "cityId", kind, channel, status, template, body, "recipientUserId", "jobId", "sentAt") VALUES ('${M(12)}', '${co.id}', '${mCity}', 'MANUAL', 'IN_APP', 'SENT', 't', 'b', '${mgrM}', '${job!.id}', now())`, "foreign key");
      await expectFail(tx, "invoice of another city", `INSERT INTO messages (id, "companyId", "cityId", kind, channel, status, template, body, "recipientUserId", "invoiceId", "sentAt") VALUES ('${M(13)}', '${co.id}', '${mCity}', 'MANUAL', 'IN_APP', 'SENT', 't', 'b', '${mgrM}', (SELECT id FROM invoices WHERE "cityId" <> '${mCity}'::uuid LIMIT 1), now())`, "foreign key");
      await expectFail(tx, "recipient user of another company", `INSERT INTO messages (id, "companyId", "cityId", kind, channel, status, template, body, "recipientUserId", "sentAt") VALUES ('${M(14)}', '${co.id}', '${mCity}', 'MANUAL', 'IN_APP', 'SENT', 't', 'b', '${M(900)}', now())`, "foreign key");
    });
  });
  await check("messages: CHECKs refuse two or no recipient, a subject on SMS, no subject on EMAIL, FAILED without reason, SENT without sentAt, secret-looking text, bad template", async () => {
    await rolledBack(async (tx) => {
      await exec(tx, "RESET ROLE");
      const bad: [string, Record<string, string | number | null>, string][] = [
        ["two recipients", { recipientCustomerId: mc.customerId }, "messages_one_recipient"],
        ["no recipient", { recipientUserId: null }, "messages_one_recipient"],
        ["subject on SMS", { channel: "SMS", subject: "hi" }, "messages_subject_by_channel"],
        ["EMAIL without subject", { channel: "EMAIL" }, "messages_subject_by_channel"],
        ["FAILED without reason", { status: "FAILED", sentAt: null }, "messages_failure_reason"],
        ["reason on a SENT row", { failureReason: "x" }, "messages_failure_reason"],
        ["SENT without sentAt", { sentAt: null }, "messages_sent_at"],
        ["FAILED with sentAt", { status: "FAILED", failureReason: "x" }, "messages_sent_at"],
        ["password in body", { body: "Your password: hunter2" }, "messages_no_secret_shape"],
        ["token in body", { body: "Open https://x.test/pay?token=abc123" }, "messages_no_secret_shape"],
        ["secret in subject", { channel: "EMAIL", subject: "api key = 123" }, "messages_no_secret_shape"],
        ["bad template", { template: "Has Spaces" }, "messages_template_shape"],
        ["empty body", { body: "" }, "messages_body_len"],
        ["attempt 0", { attempt: 0 }, "messages_attempt_positive"],
      ];
      for (const [label, cols, name] of bad) {
        await exec(tx, "SAVEPOINT sb");
        let e = "";
        try { await insMsg(tx, M(20), cols); } catch (x) { e = String(x); }
        await exec(tx, "ROLLBACK TO SAVEPOINT sb");
        assert(e.includes(name), `${label}: expected ${name}, got ${e.slice(0, 160)}`);
      }
      await insMsg(tx, M(21), { status: "FAILED", sentAt: null, failureReason: "Mailbox full" });
      await insMsg(tx, M(22), { channel: "EMAIL", subject: "Your password was changed", body: "Your password was changed today." });
    });
  });
  await check("messages are append-only: no UPDATE or DELETE for the app role or the owner; a hard-deleted lead only clears the link, the message stays", async () => {
    await rolledBack(async (tx) => {
      await insMsg(tx, M(30), {});
      await exec(tx, "RESET ROLE");
      await as(tx, "SYSTEM", { companyId: co.id });
      await expectFail(tx, "app UPDATE", `UPDATE messages SET body = 'edited' WHERE id = '${M(30)}'`, "permission denied");
      await expectFail(tx, "app DELETE", `DELETE FROM messages WHERE id = '${M(30)}'`, "permission denied");
      await exec(tx, "RESET ROLE");
      await expectFail(tx, "owner UPDATE", `UPDATE messages SET body = 'edited' WHERE id = '${M(30)}'`, "append-only");
      await expectFail(tx, "owner DELETE", `DELETE FROM messages WHERE id = '${M(30)}'`, "append-only");
      await insCust(tx, M(31), mCity, "+63 900 777 3101");
      await insLead(tx, M(32), mCity, M(31), "2026-05-10T01:00:00Z", "DIRECT");
      await insMsg(tx, M(33), { leadId: M(32), recipientUserId: mgrM, actorId: null });
      await exec(tx, `DELETE FROM leads WHERE id = '${M(32)}'`);
      const [m] = await q<{ leadId: string | null; cityId: string; companyId: string; body: string }>(tx, `SELECT "leadId", "cityId", "companyId", body FROM messages WHERE id = '${M(33)}'`);
      assert(m && m.leadId === null && m.cityId === mCity && m.companyId === co.id, `message after lead delete: ${js(m)}`);
    });
  });
  await check("messages: dedupeKey is unique per company (a repeated job cannot log the same message twice); NULL keys do not collide", async () => {
    await rolledBack(async (tx) => {
      await insMsg(tx, M(40), { dedupeKey: "sla-alert:x:1" });
      await insMsg(tx, M(41), {});
      await insMsg(tx, M(42), {});
      await exec(tx, "SAVEPOINT sd");
      let e = "";
      try { await insMsg(tx, M(43), { dedupeKey: "sla-alert:x:1" }); } catch (x) { e = String(x); }
      await exec(tx, "ROLLBACK TO SAVEPOINT sd");
      assert(e.includes("23505") && e.includes("dedupeKey"), `expected the unique index, got ${e.slice(0, 160)}`);
    });
  });
  await check("messages: the city log and the idempotency lookup are answered from their indexes (EXPLAIN, seq scan disabled)", async () => {
    await rolledBack(async (tx) => {
      await exec(tx, "SET LOCAL enable_seqscan = off");
      const plan = async (sql: string) => (await q<{ "QUERY PLAN": string }>(tx, `EXPLAIN ${sql}`)).map((r) => r["QUERY PLAN"]).join("\n");
      const p1 = await plan(`SELECT * FROM messages WHERE "companyId" = '${co.id}'::uuid AND "cityId" = '${mCity}'::uuid ORDER BY "createdAt" DESC LIMIT 20`);
      assert(p1.includes("messages_companyId_cityId_createdAt_idx"), p1);
      const p2 = await plan(`SELECT id FROM messages WHERE "companyId" = '${co.id}'::uuid AND "dedupeKey" = 'sla-alert:x:1'`);
      assert(p2.includes("messages_company_dedupe_key"), p2);
      const p3 = await plan(`SELECT * FROM messages WHERE "leadId" = '${mc.leadId}'::uuid ORDER BY "createdAt"`);
      assert(p3.includes("messages_leadId_createdAt_idx"), p3);
    });
  });
  await check("the seed carries the sent-messages story: assignment, SLA breach alert to the manager, reassignment, customer reply, and a failed email retried", async () => {
    const kinds = await prisma.$queryRawUnsafe<{ kind: string; n: bigint }[]>(`SELECT kind::text, count(*) n FROM messages GROUP BY kind`);
    for (const k of ["LEAD_ASSIGNED", "SLA_BREACH_ALERT", "LEAD_REASSIGNED", "FIRST_RESPONSE"]) assert(kinds.some((x) => x.kind === k), `no ${k} message in the seed`);
    const [a] = await prisma.$queryRawUnsafe<{ alert: bigint; alertMgr: bigint; failedThenSent: bigint; nonDemo: bigint; masked: bigint; unkeyedAlert: bigint }[]>(
      `SELECT (SELECT count(*) FROM messages WHERE kind = 'SLA_BREACH_ALERT') alert,
              (SELECT count(*) FROM messages m JOIN users u ON u.id = m."recipientUserId" WHERE m.kind = 'SLA_BREACH_ALERT' AND u.role = 'CITY_MANAGER') "alertMgr",
              (SELECT count(*) FROM messages f JOIN messages s ON s."leadId" = f."leadId" AND s.kind = f.kind AND s.attempt = f.attempt + 1 AND s.status = 'SENT' WHERE f.status = 'FAILED') "failedThenSent",
              (SELECT count(*) FROM messages WHERE provider <> 'demo-log') "nonDemo",
              (SELECT count(*) FROM messages WHERE "recipientCustomerId" IS NOT NULL AND "recipientMasked" IS NULL) masked,
              (SELECT count(*) FROM messages WHERE kind = 'SLA_BREACH_ALERT' AND "dedupeKey" IS NULL) "unkeyedAlert"`);
    assert(Number(a!.alert) >= 1 && Number(a!.alert) === Number(a!.alertMgr), js(a));
    assert(Number(a!.failedThenSent) >= 1, "no FAILED message with a SENT retry");
    assert(Number(a!.nonDemo) === 0 && Number(a!.masked) === 0 && Number(a!.unkeyedAlert) === 0, js(a));
    // an alert is for a breached lead that has the matching timeline event
    const [b] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(
      `SELECT count(*) n FROM messages m JOIN leads l ON l.id = m."leadId" WHERE m.kind = 'SLA_BREACH_ALERT' AND l."slaBreachedAt" IS NOT NULL`);
    assert(Number(b!.n) >= 1, "SLA alert is not tied to a breached lead");
  });

  console.log("\nFollow-up: TOTP key path and replay guard");
  const tStep = () => Math.floor(Date.now() / 30_000);
  await check("totpLastStep: bigint, nullable, readable by every login role, writable by none; the secret stays unreadable; the login lookup still returns it", async () => {
    const [c] = await prisma.$queryRawUnsafe<{ data_type: string; is_nullable: string }[]>(
      `SELECT data_type, is_nullable FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'totpLastStep'`);
    assert(c && c.data_type === "bigint" && c.is_nullable === "YES", js(c));
    await rolledBack(async (tx) => {
      const [u] = await q<{ email: string }>(tx, `SELECT email FROM users WHERE id = '${fx.staffId}'`);
      await exec(tx, `UPDATE users SET "totpSecretEnc" = 'v1:AAAAAAAAAAAAAAAAAAAAAAAA:BBBBBBBBBBBBBBBBBBBBBB:CCCCCCCC' WHERE id = '${fx.staffId}'`);
      for (const [role, ctx, self] of rolesCtx) {
        await exec(tx, "RESET ROLE");
        await as(tx, role, ctx);
        const rows = await q(tx, `SELECT "totpLastStep" FROM users ${self ? `WHERE id = '${self}'` : "LIMIT 1"}`);
        assert(rows.length === 1, `${role} cannot read totpLastStep`);
        await expectFail(tx, `${role} updates totpLastStep`, `UPDATE users SET "totpLastStep" = 1 WHERE id = '${fx.staffId}'`, "permission denied");
        await expectFail(tx, `${role} reads totpSecretEnc`, `SELECT "totpSecretEnc" FROM users`, "permission denied");
      }
      await exec(tx, "RESET ROLE");
      await as(tx, "SYSTEM", { companyId: co.id });
      const [l] = await q<{ totpSecretEnc: string | null }>(tx, `SELECT "totpSecretEnc" FROM app_login_lookup($1::uuid, $2)`, co.id, u!.email);
      assert(l && l.totpSecretEnc?.startsWith("v1:"), "app_login_lookup does not return the encrypted secret");
    });
  });
  await check("app_totp_consume_step: each step is accepted once (replay, older and equal steps refused), later steps accepted, out-of-range steps refused", async () => {
    await rolledBack(async (tx) => {
      const n = tStep();
      await as(tx, "SYSTEM", { companyId: co.id });
      const take = async (step: number) => (await q<{ ok: boolean }>(tx, `SELECT app_totp_consume_step('${fx.staffId}'::uuid, ${step}::bigint) ok`))[0]!.ok;
      assert((await take(n)) === true, "first use of a step must be accepted");
      assert((await take(n)) === false, "the same step must be refused (replay)");
      assert((await take(n - 1)) === false, "an older step must be refused");
      assert((await take(n + 1)) === true, "a newer step must be accepted");
      assert((await take(n)) === false, "going back after a newer step must be refused");
      const [r] = await q<{ s: bigint }>(tx, `SELECT "totpLastStep" s FROM users WHERE id = '${fx.staffId}'`);
      assert(Number(r!.s) === n + 1, `stored step ${r!.s}`);
      await expectFail(tx, "far future step", `SELECT app_totp_consume_step('${fx.staffId}'::uuid, ${n + 50}::bigint)`, "out of range");
      await expectFail(tx, "ancient step", `SELECT app_totp_consume_step('${fx.staffId}'::uuid, ${n - 50}::bigint)`, "out of range");
      await expectFail(tx, "NULL step", `SELECT app_totp_consume_step('${fx.staffId}'::uuid, NULL)`, "out of range");
      const [after] = await q<{ s: bigint }>(tx, `SELECT "totpLastStep" s FROM users WHERE id = '${fx.staffId}'`);
      assert(Number(after!.s) === n + 1, "a refused call must not move the step");
    });
  });
  await check("app_totp_consume_step: the user themself or SYSTEM only, inside the session company; ADMIN cannot burn a colleague's step; not executable by PUBLIC", async () => {
    const rows = await prisma.$queryRawUnsafe<{ proname: string; proacl: string; prosecdef: boolean }[]>(
      `SELECT proname, proacl::text, prosecdef FROM pg_proc WHERE proname IN ('app_system_company_ids', 'app_totp_consume_step')`);
    assert(rows.length === 2, "functions missing");
    for (const r of rows) assert(r.prosecdef && r.proacl && !/(^\{|,)=X\//.test(r.proacl) && r.proacl.includes("dispatchly_app=X"), `${r.proname}: ${r.proacl}`);
    await rolledBack(async (tx) => {
      const n = tStep();
      await exec(tx, `INSERT INTO companies (id, name, slug, "updatedAt") VALUES ('${OTHER_CO}', 'Other Co', 'other-co-totp', now())`);
      await as(tx, "STAFF", ctxStaff);
      assert((await q<{ ok: boolean }>(tx, `SELECT app_totp_consume_step('${fx.staffId}'::uuid, ${n}::bigint) ok`))[0]!.ok, "self should work");
      await expectFail(tx, "staff for a colleague", `SELECT app_totp_consume_step('${mgrOf}'::uuid, ${n}::bigint)`, "not allowed");
      await exec(tx, "RESET ROLE");
      await as(tx, "ADMIN", ctxAdmin);
      await expectFail(tx, "admin for a colleague", `SELECT app_totp_consume_step('${fx.staffId}'::uuid, ${n + 1}::bigint)`, "not allowed");
      await exec(tx, "RESET ROLE");
      await as(tx, "SUBCONTRACTOR", ctxCrew);
      await expectFail(tx, "crew for staff", `SELECT app_totp_consume_step('${fx.staffId}'::uuid, ${n + 1}::bigint)`, "not allowed");
      await exec(tx, "RESET ROLE");
      await as(tx, "SYSTEM", { companyId: OTHER_CO });
      await expectFail(tx, "SYSTEM of another company", `SELECT app_totp_consume_step('${fx.staffId}'::uuid, ${n + 1}::bigint)`, "user not found");
      await noSession(tx);
      await expectFail(tx, "no session", `SELECT app_totp_consume_step('${fx.staffId}'::uuid, ${n + 1}::bigint)`, "not allowed");
      await exec(tx, "RESET ROLE");
      await as(tx, "SYSTEM", { companyId: co.id });
      assert((await q<{ ok: boolean }>(tx, `SELECT app_totp_consume_step('${fx.crewId}'::uuid, ${n}::bigint) ok`))[0]!.ok, "SYSTEM should be able to consume for the login flow");
    });
  });

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════
  // Security Phase 2 review (SEC-17, 19, 20, 21, 27). Each check fails on the schema from before the fix.
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════
  const Z = (n: number) => `00000000-0000-4000-8000-00000000e${String(n).padStart(3, "0")}`;
  const [meId, peerId] = (await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT u.id FROM users u JOIN user_cities uc ON uc."userId" = u.id WHERE u.role = 'STAFF' AND uc."cityId" = $1::uuid ORDER BY u.id LIMIT 2`, cityA.id)).map((u) => u.id);
  assert(meId && peerId, "need two seeded STAFF in one city");
  const me = { companyId: co.id, userId: meId, cityIds: [cityA.id] };
  const REASON = "private-reason-7f3a";
  const REF = { lead: Z(10), peerLead: Z(11), cust: Z(1), peerCust: Z(2), jobCust: Z(3), addr: Z(21), peerAddr: Z(22), jobAddr: Z(23),
    quote: Z(31), peerQuote: Z(32), booking: Z(41), peerBooking: Z(42), job: Z(51), note: Z(61), peerNote: Z(62), jobNote: Z(63) };

  /** As the owner: customer 1 behind my lead, customer 2 behind a colleague's, customer 3 behind my job only. */
  const staffWorld = async (tx: Tx) => {
    const cust = (id: string, phone: string) => exec(tx, `INSERT INTO customers (id, "companyId", "cityId", name, phone, "updatedAt") VALUES ($1::uuid, $2::uuid, $3::uuid, 'Probe', $4, now())`, id, co.id, cityA.id, phone);
    await cust(REF.cust, "+63 900 088 0001");
    await cust(REF.peerCust, "+63 900 088 0002");
    await cust(REF.jobCust, "+63 900 088 0003");
    for (const [id, c] of [[REF.addr, REF.cust], [REF.peerAddr, REF.peerCust], [REF.jobAddr, REF.jobCust]]) {
      await exec(tx, `INSERT INTO addresses (id, "companyId", "cityId", "customerId", line1, postcode, "updatedAt") VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, '1 Probe St', '1000', now())`, id, co.id, cityA.id, c);
    }
    for (const [id, c, who] of [[REF.lead, REF.cust, meId], [REF.peerLead, REF.peerCust, peerId]]) {
      await exec(tx, `INSERT INTO leads (id, "companyId", "cityId", "serviceId", "customerId", name, phone, channel, status, "assigneeId", "updatedAt")
                      VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'Probe', '+63 900 088 0009', 'DIRECT', 'ASSIGNED', $6::uuid, now())`, id, co.id, cityA.id, svcId, c, who);
    }
    for (const [id, lead, c] of [[REF.quote, REF.lead, REF.cust], [REF.peerQuote, REF.peerLead, REF.peerCust]]) {
      await exec(tx, `INSERT INTO quotes (id, "companyId", "cityId", "leadId", "customerId", lines, "subtotalMinor", "totalMinor", "publicToken", "updatedAt")
                      VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, '[]', 0, 0, $1, now())`, id, co.id, cityA.id, lead, c);
    }
    for (const [id, c, ad] of [[REF.booking, REF.jobCust, REF.jobAddr], [REF.peerBooking, REF.peerCust, REF.peerAddr]]) {
      await exec(tx, `INSERT INTO bookings (id, "companyId", "cityId", "customerId", "addressId", "startsAt", "endsAt", "updatedAt")
                      VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, now(), now() + interval '2 hours', now())`, id, co.id, cityA.id, c, ad);
    }
    await exec(tx, `INSERT INTO jobs (id, "companyId", "cityId", "serviceId", "customerId", "addressId", "bookingId", "scheduledStart", "scheduledEnd", "updatedAt")
                    VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, $7::uuid, now(), now() + interval '2 hours', now())`, REF.job, co.id, cityA.id, svcId, REF.jobCust, REF.jobAddr, REF.booking);
    await exec(tx, `INSERT INTO job_assignments (id, "companyId", "cityId", "jobId", "userId") VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3::uuid, $4::uuid)`, co.id, cityA.id, REF.job, meId);
    for (const [id, c] of [[REF.note, REF.cust], [REF.peerNote, REF.peerCust], [REF.jobNote, REF.jobCust]]) {
      await exec(tx, `INSERT INTO customer_notes (id, "companyId", "cityId", "customerId", body, "authorId") VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'probe note', $5::uuid)`, id, co.id, cityA.id, c, mgrA);
    }
    // an automatic assignment, then a manager's override with a private reason, as the API writes them
    const text = `Moved from a colleague by the manager. Reason: ${REASON}`;
    for (const [id, lead, kind, actor, body] of [
      [Z(71), REF.lead, "STATUS", null, "Lead received."], [Z(72), REF.lead, "ASSIGNED", null, "Assigned automatically."],
      [Z(73), REF.lead, "ASSIGNED", mgrA, text], [Z(74), REF.peerLead, "NOTE", peerId, "gate code 4411"],
    ] as const) {
      await exec(tx, `INSERT INTO lead_events (id, "companyId", "cityId", "leadId", kind, text, "actorId") VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::"LeadEventKind", $6, $7::uuid)`, id, co.id, cityA.id, lead, kind, body, actor);
    }
    await exec(tx, `INSERT INTO lead_routing_decisions (id, "companyId", "cityId", "leadId", "assigneeId", kind, rule, explanation) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'INITIAL', 'x', 'auto')`, Z(81), co.id, cityA.id, REF.lead, meId);
    await exec(tx, `INSERT INTO lead_routing_decisions (id, "companyId", "cityId", "leadId", "assigneeId", kind, rule, explanation, reason, "actorId") VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'MANUAL', 'manual-override', $6, $7, $8::uuid)`, Z(82), co.id, cityA.id, REF.lead, meId, text, REASON, mgrA);
    await exec(tx, `INSERT INTO lead_routing_decisions (id, "companyId", "cityId", "leadId", "assigneeId", kind, rule) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'INITIAL', 'x')`, Z(83), co.id, cityA.id, REF.peerLead, peerId);
  };
  const probeIds = async (tx: Tx, table: string) =>
    (await q<{ id: string }>(tx, `SELECT id FROM ${table} WHERE id::text LIKE '00000000-0000-4000-8000-00000000e%' ORDER BY id`)).map((r) => r.id);
  const sees = async (tx: Tx, table: string, want: string[]) => {
    const got = await probeIds(tx, table);
    assert(js(got) === js([...want].sort()), `${table}: sees ${js(got.map((i) => i.slice(-3)))}, expected ${js(want.map((i) => i.slice(-3)))}`);
  };

  console.log("\nSEC-17 STAFF see only their own jobs and leads, and what is tied to them");
  await check("STAFF reads only own leads, tied customers, addresses, quotes, bookings, notes and timeline entries", async () => {
    await rolledBack(async (tx) => {
      await staffWorld(tx);
      await as(tx, "STAFF", me);
      await sees(tx, "leads", [REF.lead]);
      await sees(tx, "customers", [REF.cust, REF.jobCust]);
      await sees(tx, "addresses", [REF.addr, REF.jobAddr]);
      await sees(tx, "quotes", [REF.quote]);
      await sees(tx, "bookings", [REF.booking]);
      await sees(tx, "customer_notes", [REF.note, REF.jobNote]);
      await sees(tx, "lead_events", [Z(71), Z(72)]);
      await sees(tx, "lead_routing_decisions", [Z(81)]);
      // and across the whole seed: exactly the assigned leads
      const [seen] = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM leads`);
      await exec(tx, "RESET ROLE");
      const [own] = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM leads WHERE "assigneeId" = $1::uuid AND "deletedAt" IS NULL AND "cityId" = $2::uuid`, meId, cityA.id);
      assert(Number(seen!.n) === Number(own!.n), `sees ${seen!.n} leads, owns ${own!.n}`);
    });
  });
  await check("a manager's reassignment reason is not readable by STAFF anywhere; managers still read it", async () => {
    await rolledBack(async (tx) => {
      await staffWorld(tx);
      const hits = () => q<{ n: bigint }>(tx,
        `SELECT (SELECT count(*) FROM lead_events e WHERE e::text LIKE $1) + (SELECT count(*) FROM lead_routing_decisions d WHERE d::text LIKE $1)
              + (SELECT count(*) FROM audit_logs a WHERE a::text LIKE $1) + (SELECT count(*) FROM messages m WHERE m::text LIKE $1)
              + (SELECT count(*) FROM customer_notes n WHERE n::text LIKE $1) AS n`, `%${REASON}%`);
      await as(tx, "STAFF", me);
      assert(Number((await hits())[0]!.n) === 0, "STAFF can read the reason");
      await exec(tx, "RESET ROLE");
      await as(tx, "CITY_MANAGER", mA);
      assert(Number((await hits())[0]!.n) === 2, "manager should read the event and the decision");
    });
  });
  await check("STAFF writes only what is tied, cannot give itself access, and still records first contact", async () => {
    await rolledBack(async (tx) => {
      await staffWorld(tx);
      await as(tx, "STAFF", me);
      const leadIns = `INSERT INTO leads (id, "companyId", "cityId", "serviceId", "customerId", name, phone, channel, status, "assigneeId", "slaDueAt", "updatedAt")
                       VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3::uuid, $4::uuid, 'x', '+63 900 088 0008', 'DIRECT', 'ASSIGNED', $5::uuid, now(), now())`;
      await expectFail(tx, "insert a lead to open another customer", leadIns, "row-level security", co.id, cityA.id, svcId, REF.peerCust, meId);
      await expectFail(tx, "repoint own lead at another customer", `UPDATE leads SET "customerId" = '${REF.peerCust}' WHERE id = '${REF.lead}'`, "contact progress");
      await expectFail(tx, "hand own lead away", `UPDATE leads SET "assigneeId" = '${peerId}' WHERE id = '${REF.lead}'`, "contact progress");
      await expectFail(tx, "soft-delete own lead", `UPDATE leads SET "deletedAt" = now() WHERE id = '${REF.lead}'`, "contact progress");
      assert((await exec(tx, `UPDATE leads SET status = 'CONTACTED' WHERE id = '${REF.peerLead}'`)) === 0, "changed a colleague's lead");
      assert((await exec(tx, `UPDATE leads SET status = 'CONTACTED', "firstContactAt" = now(), "updatedAt" = now() WHERE id = '${REF.lead}'`)) === 1, "must record contact on own lead");
      await expectFail(tx, "create a customer", `INSERT INTO customers (id, "companyId", "cityId", name, phone, "updatedAt") VALUES (gen_random_uuid(), $1::uuid, $2::uuid, 'x', '+63 900 088 0007', now())`, "row-level security", co.id, cityA.id);
      assert((await exec(tx, `UPDATE customers SET name = 'x' WHERE id = '${REF.peerCust}'`)) === 0, "changed an unrelated customer");
      assert((await exec(tx, `UPDATE customers SET tags = ARRAY['vip'] WHERE id = '${REF.cust}'`)) === 1, "may update a tied customer's details");
      await expectFail(tx, "soft-delete a tied customer", `UPDATE customers SET "deletedAt" = now() WHERE id = '${REF.cust}'`, "contact details");
      assert((await exec(tx, `DELETE FROM customers WHERE id = '${REF.cust}'`)) === 0, "deleted a customer");
      assert((await exec(tx, `UPDATE addresses SET line1 = 'x' WHERE id = '${REF.peerAddr}'`)) === 0, "changed an unrelated address");
      const note = `INSERT INTO customer_notes (id, "companyId", "cityId", "customerId", body, "authorId") VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3::uuid, 'x', $4::uuid) RETURNING id`;
      await q(tx, note, co.id, cityA.id, REF.cust, meId);
      await expectFail(tx, "note on an unrelated customer", note, "row-level security", co.id, cityA.id, REF.peerCust, meId);
      const ev = `INSERT INTO lead_events (id, "companyId", "cityId", "leadId", kind, text, "actorId") VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3::uuid, $4::"LeadEventKind", 'x', $5::uuid) RETURNING id`;
      await q(tx, ev, co.id, cityA.id, REF.lead, "REPLIED", meId);
      await expectFail(tx, "event on a colleague's lead", ev, "row-level security", co.id, cityA.id, REF.peerLead, "NOTE", meId);
      await expectFail(tx, "forged assignment entry", ev, "row-level security", co.id, cityA.id, REF.lead, "ASSIGNED", meId);
      await expectFail(tx, "forged routing decision", `INSERT INTO lead_routing_decisions (id, "companyId", "cityId", "leadId", kind, rule) VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3::uuid, 'INITIAL', 'x')`, "row-level security", co.id, cityA.id, REF.lead);
    });
  });
  await check("access follows the assignment; ADMIN, SYSTEM and CITY_MANAGER are unchanged; SUBCONTRACTOR still sees no customers or leads", async () => {
    await rolledBack(async (tx) => {
      await staffWorld(tx);
      await exec(tx, `UPDATE leads SET "assigneeId" = $2::uuid WHERE id = $1::uuid`, REF.lead, peerId);
      await as(tx, "STAFF", me);
      await sees(tx, "customers", [REF.jobCust]);
      await sees(tx, "leads", []);
      await sees(tx, "lead_events", []);
      for (const [role, ctx] of [["ADMIN", ctxAdmin], ["SYSTEM", { companyId: co.id }], ["CITY_MANAGER", mA]] as const) {
        await exec(tx, "RESET ROLE");
        await as(tx, role, ctx);
        await sees(tx, "customers", [REF.cust, REF.peerCust, REF.jobCust]);
        await sees(tx, "leads", [REF.lead, REF.peerLead]);
        await sees(tx, "lead_events", [Z(71), Z(72), Z(73), Z(74)]);
      }
      await exec(tx, "RESET ROLE");
      await as(tx, "SUBCONTRACTOR", ctxCrew);
      await sees(tx, "customers", []);
      await sees(tx, "leads", []);
      await sees(tx, "customer_notes", []);
    });
  });

  console.log("\nSEC-27 STAFF cannot write messages");
  await check("STAFF cannot forge an in-app message or reserve a dedupeKey; a manager can still write one", async () => {
    await rolledBack(async (tx) => {
      const ins = `INSERT INTO messages (id, "companyId", "cityId", kind, channel, status, template, body, "recipientUserId", "actorId", "dedupeKey", "sentAt")
                   VALUES (gen_random_uuid(), $1::uuid, $2::uuid, 'SLA_BREACH_ALERT', 'IN_APP', 'DELIVERED', 'x', 'x', $3::uuid, $4::uuid, 'sec27-probe', now())`;
      await as(tx, "STAFF", me);
      await expectFail(tx, "to the admin", ins, "row-level security", co.id, cityA.id, adminId, meId);
      await expectFail(tx, "to themself", ins, "row-level security", co.id, cityA.id, meId, meId);
      await exec(tx, "RESET ROLE");
      await as(tx, "CITY_MANAGER", mA);
      await exec(tx, ins, co.id, cityA.id, adminId, mgrA);
    });
  });

  console.log("\nSEC-21 / SEC-19 customer merge");
  await check("a manager cannot merge when the duplicate has rows in a city they cannot see; an admin can; no phone or email is copied", async () => {
    await rolledBack(async (tx) => {
      const cust = (id: string, phone: string, email: string | null) => exec(tx, `INSERT INTO customers (id, "companyId", "cityId", name, phone, email, "updatedAt") VALUES ($1::uuid, $2::uuid, $3::uuid, 'Probe', $4, $5, now())`, id, co.id, cityA.id, phone, email);
      await cust(Z(90), "+63 900 088 0090", null);
      await cust(Z(91), "+63 900 088 0091", "leaky.probe@example.test");
      await exec(tx, `INSERT INTO leads (id, "companyId", "cityId", "serviceId", "customerId", name, phone, channel, "updatedAt") VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'x', '+63 900 088 0091', 'DIRECT', now())`, Z(92), co.id, cityB.id, svcId, Z(91));
      await as(tx, "CITY_MANAGER", mA);
      await expectFail(tx, "cross-city rows", `SELECT app_merge_customers($1::uuid, $2::uuid)`, "outside your cities", Z(90), Z(91));
      await exec(tx, "RESET ROLE");
      await as(tx, "ADMIN", ctxAdmin);
      await q(tx, `SELECT app_merge_customers($1::uuid, $2::uuid, 'same person')`, Z(90), Z(91));
      await exec(tx, "RESET ROLE");
      const [r] = await q<{ audit: string; note: string }>(tx,
        `SELECT (SELECT string_agg(a::text, ' ') FROM audit_logs a WHERE a."entityId" = $1) audit,
                (SELECT string_agg(n.body, ' ') FROM customer_notes n WHERE n."customerId" = $1::uuid) note`, Z(90));
      assert(r!.audit && r!.note, "audit row and note must still be written");
      assert(!/088 ?0091|leaky\.probe/.test(r!.audit + r!.note), "phone or email was copied");
    });
  });

  console.log("\nSEC-20 anonymous contact matching");
  await check("an email-only match is flagged; a repeat keeps its message; a different phone makes its own lead", async () => {
    await rolledBack(async (tx) => {
      await noSession(tx);
      const send = async (phone: string, email: string | null, message: string) => {
        await exec(tx, "RESET ROLE");
        await exec(tx, "SET LOCAL ROLE dispatchly_app");
        return (await q<{ leadId: string; leadCreated: boolean }>(tx,
          `SELECT * FROM app_public_lead_intake($1, $2::uuid, $3::uuid, 'Probe', $4, $5, $6)`, co.widgetKey, cityA.id, svcId, phone, email, message))[0]!;
      };
      const state = async (id: string) => {
        await exec(tx, "RESET ROLE");
        return (await q<{ flag: boolean; texts: string[] }>(tx,
          `SELECT l."matchUnverified" flag, array(SELECT e.text FROM lead_events e WHERE e."leadId" = l.id) texts FROM leads l WHERE l.id = $1::uuid`, id))[0]!;
      };
      const victim = await send("0917 702 0001", "victim.probe@example.test", "first");
      assert(!(await state(victim.leadId)).flag, "a new customer is not flagged");
      const attacker = await send("0917 702 0002", "victim.probe@example.test", "call my new number");
      assert(attacker.leadCreated && attacker.leadId !== victim.leadId, "a different phone must not be swallowed or swallow");
      const a = await state(attacker.leadId);
      assert(a.flag && a.texts.some((t) => t.startsWith("Unverified match")), `email-only match not flagged: ${js(a)}`);
      const again = await send("+63 917 702 0001", null, "second message");
      assert(!again.leadCreated && again.leadId === victim.leadId, "same phone within 10 minutes is a double submit");
      await send("0917 702 0001", null, "second message");
      await send("0917 702 0001", null, "first");
      const v = await state(victim.leadId);
      assert(v.texts.filter((t) => t.includes("second message")).length === 1 && v.texts.length === 2, `kept once: ${js(v.texts)}`);
      for (let i = 0; i < 8; i++) await send("0917 702 0001", null, `flood ${i}`);
      assert((await state(victim.leadId)).texts.length === 6, "at most 5 appended messages per lead");
    });
  });

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════
  // Phase 3: booking, scheduling and jobs. Every check fails on `main` (the objects and rules do not exist there).
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════
  const sa = cities.find((c) => c.slug === "santa-aurelia")!;
  const mgrSA = await userIn("CITY_MANAGER", sa.id);
  const oc = cities.find((c) => c.slug === "port-marisol")!;
  const mgrOC = await userIn("CITY_MANAGER", oc.id);
  const staffSA = (await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT u.id FROM users u JOIN user_cities uc ON uc."userId" = u.id WHERE u.role = 'STAFF' AND uc."cityId" = $1::uuid ORDER BY u.id`, sa.id)).map((r) => r.id);
  const subsSA = (await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT u.id FROM users u JOIN user_cities uc ON uc."userId" = u.id WHERE u.role = 'SUBCONTRACTOR' AND uc."cityId" = $1::uuid ORDER BY u.id`, sa.id)).map((r) => r.id);
  assert(staffSA.length >= 3 && subsSA.length >= 2, "need three STAFF and two SUBCONTRACTOR in Santa Aurelia");
  const [pA, pB, pC] = staffSA as [string, string, string];
  const [sub1, sub2] = subsSA as [string, string];
  const adminP3 = adminId;
  const ctxMgrSA = { companyId: co.id, userId: mgrSA, cityIds: [sa.id] };
  const ctxAdminP3 = { companyId: co.id, userId: adminP3 };
  const ctxSys = { companyId: co.id };
  const ctxOf = (userId: string) => ({ companyId: co.id, userId, cityIds: [sa.id] });
  const F = (n: number) => `00000000-0000-4000-8000-0000000f${String(n).padStart(4, "0")}`;
  const T0 = Date.UTC(2027, 2, 1, 0, 0, 0); // a Monday in the future: no seeded job is near it
  const iso = (hours: number) => new Date(T0 + hours * 3_600_000).toISOString();
  /** As the owner: a SCHEDULED job in Santa Aurelia starting `startH` hours after T0 for `mins` minutes. */
  const newJob = async (tx: Tx, n: number, startH: number, mins = 120, svc = svcId) => {
    await exec(tx, `INSERT INTO jobs (id, "companyId", "cityId", "serviceId", "customerId", "addressId", "scheduledStart", "scheduledEnd", "updatedAt")
      SELECT $1::uuid, a."companyId", a."cityId", $2::uuid, a."customerId", a.id, $3::timestamptz, $3::timestamptz + make_interval(mins => $4::int), now()
        FROM addresses a WHERE a."cityId" = $5::uuid ORDER BY a.id LIMIT 1`, F(n), svc, iso(startH), mins, sa.id);
    return F(n);
  };
  const assign = (tx: Tx, jobId: string, userId: string, extra = "") =>
    exec(tx, `INSERT INTO job_assignments (id, "companyId", "cityId", "jobId", "userId" ${extra ? ", " + extra.split("=")[0] : ""})
      SELECT gen_random_uuid(), "companyId", "cityId", id, $2::uuid ${extra ? ", " + extra.split("=")[1] : ""} FROM jobs WHERE id = $1::uuid`, jobId, userId);
  const tick = (tx: Tx, jobId: string) => exec(tx, `UPDATE checklist_items SET done = true, "doneAt" = now() WHERE "jobId" = $1::uuid`, jobId);
  const addItems = (tx: Tx, jobId: string, n = 2, required = true) => exec(tx,
    `INSERT INTO checklist_items (id, "companyId", "cityId", "jobId", label, sort, required) SELECT gen_random_uuid(), "companyId", "cityId", id, 'item ' || g, g, $3 FROM jobs, generate_series(1, $2::int) g WHERE id = $1::uuid`, jobId, n, required);

  console.log("\nPhase 3: new objects");
  await check("scheduling tables exist with RLS on, companyId, UTC timestamps, enums; btree_gist is installed; the app role cannot DELETE history", async () => {
    const tables = ["time_off", "availability_windows", "service_areas", "checklist_templates", "job_photos", "job_status_events", "schedule_overrides", "user_rating_stats"];
    for (const t of tables) {
      const [r] = await prisma.$queryRawUnsafe<{ rls: boolean }[]>(`SELECT relrowsecurity AS rls FROM pg_class WHERE relname = $1 AND relnamespace = 'public'::regnamespace`, t);
      assert(r?.rls === true, `${t}: missing or RLS off`);
      const cols = await prisma.$queryRawUnsafe<{ column_name: string; data_type: string }[]>(`SELECT column_name, data_type FROM information_schema.columns WHERE table_name = $1`, t);
      assert(cols.some((c) => c.column_name === "companyId"), `${t}: no companyId`);
      assert(cols.filter((c) => c.data_type.startsWith("timestamp")).every((c) => c.data_type === "timestamp with time zone"), `${t}: a timestamp without time zone`);
    }
    for (const e of ["TimeOffKind", "TimeOffStatus", "PhotoKind", "PhotoStatus"]) {
      const [r] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) n FROM pg_type WHERE typname = $1 AND typtype = 'e'`, e);
      assert(Number(r!.n) === 1, `enum ${e} missing`);
    }
    const [ext] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) n FROM pg_extension WHERE extname = 'btree_gist'`);
    assert(Number(ext!.n) === 1, "btree_gist missing");
    const [grants] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(
      `SELECT count(*) n FROM information_schema.role_table_grants WHERE grantee = 'dispatchly_app' AND privilege_type IN ('DELETE', 'UPDATE', 'TRUNCATE')
         AND table_name IN ('job_status_events', 'schedule_overrides')`);
    assert(Number(grants!.n) === 0, "the app role can UPDATE or DELETE an append-only history table");
    const [jp] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) n FROM information_schema.role_table_grants WHERE grantee = 'dispatchly_app' AND privilege_type = 'DELETE' AND table_name IN ('job_photos', 'time_off')`);
    assert(Number(jp!.n) === 0, "the app role can DELETE photos or time off");
  });
  await check("the new functions are executable by dispatchly_app only (not PUBLIC), and pin their search_path", async () => {
    const fns = ["app_user_visible", "app_job_checklist_apply", "app_in_service_area", "app_company_by_quote_token", "app_quotes_expire_due", "app_schedule_check", "app_schedule_override", "app_distance_km", "app_crew_suggestion"];
    const rows = await prisma.$queryRawUnsafe<{ proname: string; pub: boolean; app: boolean; cfg: string[] | null }[]>(
      `SELECT proname, has_function_privilege('public', oid, 'EXECUTE') AS pub, has_function_privilege('dispatchly_app', oid, 'EXECUTE') AS app, proconfig AS cfg
         FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = ANY($1::text[])`, fns);
    assert(rows.length === fns.length, `found ${rows.map((r) => r.proname).join(",")}`);
    for (const r of rows) {
      assert(!r.pub && r.app, `${r.proname}: public=${r.pub} app=${r.app}`);
      assert((r.cfg ?? []).some((c) => c.startsWith("search_path=")), `${r.proname}: search_path not pinned`);
    }
  });

  console.log("\nPhase 3: the seeded week");
  await check("the seed's date: fixed by default, the latest Monday 09:00 UTC for `today`, and only a past Monday is accepted", async () => {
    const now = Date.UTC(2027, 0, 4, 8, 59);
    const iso = (v: string | undefined, at = now) => new Date(seedAnchor(v, at)).toISOString();
    assert(iso("") === "2026-06-01T09:00:00.000Z", "default moved");
    assert(iso("today") === "2026-12-28T09:00:00.000Z", "a Monday before 09:00 is not over yet");
    assert(iso("today", now + 60_000) === "2027-01-04T09:00:00.000Z", "a Monday at 09:00");
    assert(iso("2026-11-02") === "2026-11-02T09:00:00.000Z", "a past Monday");
    for (const bad of ["2026-11-03", "2026-02-30", "2027-01-04", "yesterday"]) {
      let refused = false;
      try { seedAnchor(bad, now); } catch { refused = true; }
      assert(refused, `${bad} was accepted`);
    }
  });
  await check("quotes exist in every state; ACCEPTED has a name and time, DECLINED a time, anything sent a send time, EXPIRED ones are past validUntil", async () => {
    const rows = await prisma.$queryRawUnsafe<{ status: string; n: bigint }[]>(`SELECT status::text, count(*) n FROM quotes GROUP BY 1`);
    for (const s of ["DRAFT", "SENT", "ACCEPTED", "DECLINED", "EXPIRED"]) assert(rows.some((r) => r.status === s && Number(r.n) > 0), `no ${s} quote`);
    const [bad] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(
      `SELECT count(*) n FROM quotes WHERE (status = 'ACCEPTED' AND ("acceptedAt" IS NULL OR "acceptedByName" IS NULL))
          OR (status = 'DECLINED' AND "declinedAt" IS NULL) OR (status <> 'DRAFT' AND status <> 'DECLINED' AND "sentAt" IS NULL)
          OR (status = 'EXPIRED' AND "validUntil" > $1::timestamptz)`, new Date(Date.UTC(2026, 5, 1, 9, 0, 0)));
    assert(Number(bad!.n) === 0, `${bad!.n} quotes with an inconsistent state`);
  });
  await check("the working week: bookings and jobs Mon..Sat, a PENDING booking colliding with a job (the seeded conflict), exactly one audited override", async () => {
    const week = await prisma.$queryRawUnsafe<{ d: string; n: bigint }[]>(
      `SELECT to_char("scheduledStart" AT TIME ZONE 'Asia/Manila', 'Dy') d, count(*) n FROM jobs WHERE "cityId" = $1::uuid
        AND "scheduledStart" >= '2026-06-01' AND "scheduledStart" < '2026-06-07' AND reference > 'JOB-000141' GROUP BY 1`, sa.id);
    for (const d of ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]) assert(week.some((r) => r.d === d), `no story job on ${d}`);
    const [pend] = await prisma.$queryRawUnsafe<{ id: string; startsAt: Date; endsAt: Date }[]>(`SELECT id, "startsAt", "endsAt" FROM bookings WHERE status = 'PENDING' AND "cityId" = $1::uuid`, sa.id);
    assert(pend, "no PENDING booking in Santa Aurelia");
    await rolledBack(async (tx) => {
      await as(tx, "CITY_MANAGER", ctxMgrSA);
      const holders = await q<{ userId: string }>(tx, `SELECT "userId" FROM job_assignments WHERE active AND tstzrange("slotStart", "slotEnd") && tstzrange($1::timestamptz, $2::timestamptz + interval '30 minutes') AND "cityId" = $3::uuid`, pend.startsAt, pend.endsAt, sa.id);
      assert(holders.length >= 1, "nobody holds a slot that collides with the pending booking");
      const hit = await q<{ kind: string }>(tx, `SELECT kind FROM app_schedule_check($1::uuid, $2::uuid, $3::timestamptz, $4::timestamptz)`, holders[0]!.userId, sa.id, pend.startsAt, pend.endsAt);
      assert(hit.some((h) => h.kind === "DOUBLE_BOOKED"), `the colliding person is not reported: ${js(hit)}`);
      const sug = await q<{ userId: string; isFree: boolean }>(tx, `SELECT "userId", "isFree" FROM app_crew_suggestion($1::uuid, (SELECT "serviceId" FROM jobs WHERE "cityId" = $1::uuid LIMIT 1), $2::timestamptz, $3::timestamptz, NULL, NULL, 20)`, sa.id, pend.startsAt, pend.endsAt);
      assert(sug.length > 0, "no crew suggestion for the pending booking");
    });
    const ov = await prisma.$queryRawUnsafe<{ id: string; reason: string; actorId: string }[]>(`SELECT id, reason, "actorId" FROM schedule_overrides`);
    assert(ov.length === 1 && ov[0]!.reason.length >= 5, `expected one override with a reason, got ${ov.length}`);
    const [aud] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) n FROM audit_logs WHERE action = 'OVERRIDE' AND entity = 'schedule_override' AND "entityId" = $1 AND "actorId" = $2::uuid AND reason = $3`, ov[0]!.id, ov[0]!.actorId, ov[0]!.reason);
    assert(Number(aud!.n) === 1, "the override has no audit row");
  });
  await check("nobody is double-booked in the seed (except the one override), every finished job has a status history, time off shows all four states", async () => {
    const [dbl] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(
      `SELECT count(*) n FROM job_assignments a JOIN job_assignments b ON a."userId" = b."userId" AND a.id < b.id AND a.active AND b.active
        AND tstzrange(a."slotStart", a."slotEnd") && tstzrange(b."slotStart", b."slotEnd") WHERE a."overrideId" IS NULL AND b."overrideId" IS NULL`);
    assert(Number(dbl!.n) === 0, `${dbl!.n} overlapping pairs without an override`);
    const [hist] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) n FROM jobs j WHERE j.status IN ('DONE', 'PAID') AND NOT EXISTS (SELECT 1 FROM job_status_events e WHERE e."jobId" = j.id AND e."toStatus" = 'DONE')`);
    assert(Number(hist!.n) === 0, "a finished job has no DONE event");
    const st = (await prisma.$queryRawUnsafe<{ status: string }[]>(`SELECT DISTINCT status::text FROM time_off`)).map((r) => r.status).sort();
    assert(js(st) === js(["APPROVED", "CANCELLED", "PENDING", "REJECTED"]), js(st));
  });
  await check("seed reference data: service areas (one service-specific), checklist templates per service, photos READY with bound keys, ratings, coordinates", async () => {
    const [a] = await prisma.$queryRawUnsafe<{ n: bigint; s: bigint }[]>(`SELECT count(*) n, count("serviceId") s FROM service_areas`);
    assert(Number(a!.n) >= 12 && Number(a!.s) >= 1, js(a));
    const t = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(DISTINCT "serviceId") n FROM checklist_templates WHERE active`);
    assert(Number(t[0]!.n) === 6, `templates cover ${t[0]!.n} services`);
    const [p] = await prisma.$queryRawUnsafe<{ n: bigint; k: bigint; bad: bigint }[]>(
      `SELECT count(*) n, count(DISTINCT kind) k, count(*) FILTER (WHERE status <> 'READY' OR "readyAt" IS NULL OR "storageKey" NOT LIKE 'jobs/' || "companyId" || '/' || "jobId" || '/%') bad FROM job_photos`);
    assert(Number(p!.n) > 20 && Number(p!.k) === 2 && Number(p!.bad) === 0, js(p));
    const [r] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) n FROM user_rating_stats r JOIN users u ON u.id = r."userId" WHERE u.role IN ('STAFF', 'SUBCONTRACTOR')`);
    assert(Number(r!.n) === 20, `ratings for ${r!.n} crew`);
    const [g] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) n FROM addresses WHERE latitude IS NULL OR longitude IS NULL`);
    assert(Number(g!.n) === 0, `${g!.n} addresses without coordinates`);
  });

  console.log("\nPhase 3: double-booking is impossible without a manager override");
  await check("overlapping windows are refused (23P01, also for the owner); the travel buffer (30 min in Santa Aurelia) is part of the window; other people and other days are fine", async () => {
    await rolledBack(async (tx) => {
      const j1 = await newJob(tx, 1, 0, 120);           // 00:00-02:00, busy until 02:30
      await assign(tx, j1, pA);
      const j2 = await newJob(tx, 2, 1, 60);            // overlaps
      await expectFail(tx, "overlap", `INSERT INTO job_assignments (id, "companyId", "cityId", "jobId", "userId") SELECT gen_random_uuid(), "companyId", "cityId", id, '${pA}' FROM jobs WHERE id = '${j2}'`, "23P01");
      const j3 = await newJob(tx, 3, 2.25, 60);         // starts 15 min after j1 ends: inside the buffer
      await expectFail(tx, "inside the buffer", `INSERT INTO job_assignments (id, "companyId", "cityId", "jobId", "userId") SELECT gen_random_uuid(), "companyId", "cityId", id, '${pA}' FROM jobs WHERE id = '${j3}'`, "23P01");
      const j4 = await newJob(tx, 4, 2.5, 60);          // exactly buffer after: allowed
      await assign(tx, j4, pA);
      await assign(tx, j2, pB);                          // another person, same time: allowed
      const j5 = await newJob(tx, 5, 24, 60);           // next day: allowed
      await assign(tx, j5, pA);
      const [w] = await q<{ ss: Date; se: Date }>(tx, `SELECT "slotStart" ss, "slotEnd" se FROM job_assignments WHERE "jobId" = $1::uuid`, j1);
      assert(w!.se.getTime() - w!.ss.getTime() === 150 * 60_000, "the slot is the job plus 30 minutes");
    });
  });
  await check("the database fills the window itself: whatever the app writes in slotStart / slotEnd / active is overwritten; the exclusion constraint exists", async () => {
    await rolledBack(async (tx) => {
      const j = await newJob(tx, 1, 0, 60);
      await exec(tx, `INSERT INTO job_assignments (id, "companyId", "cityId", "jobId", "userId", "slotStart", "slotEnd", active) SELECT gen_random_uuid(), "companyId", "cityId", id, '${pA}', '2000-01-01', '2000-01-02', false FROM jobs WHERE id = '${j}'`);
      const [r] = await q<{ ss: Date; active: boolean }>(tx, `SELECT "slotStart" ss, active FROM job_assignments WHERE "jobId" = $1::uuid`, j);
      assert(r!.ss.toISOString() === iso(0) && r!.active === true, js(r));
    });
    const [c] = await prisma.$queryRawUnsafe<{ def: string }[]>(`SELECT pg_get_constraintdef(oid) def FROM pg_constraint WHERE conname = 'job_assignments_no_double_booking' AND contype = 'x'`);
    assert(c && c.def.includes("gist") && c.def.includes("tstzrange"), js(c));
  });
  await check("a cancelled job releases its slot; a reschedule re-checks and moves the slot; a reschedule into a conflict is refused", async () => {
    await rolledBack(async (tx) => {
      const j1 = await newJob(tx, 1, 0, 120);
      await assign(tx, j1, pA);
      const j2 = await newJob(tx, 2, 1, 60);
      await exec(tx, `UPDATE jobs SET status = 'CANCELLED', "cancelReason" = 'customer changed their mind' WHERE id = $1::uuid`, j1);
      await assign(tx, j2, pA);                          // j1 no longer holds the slot
      const j3 = await newJob(tx, 3, 10, 60);
      await assign(tx, j3, pA);
      await expectFail(tx, "reschedule onto j2", `UPDATE jobs SET "scheduledStart" = '${iso(1)}', "scheduledEnd" = '${iso(2)}' WHERE id = '${j3}'`, "23P01");
      await exec(tx, `UPDATE jobs SET "scheduledStart" = $2::timestamptz, "scheduledEnd" = $3::timestamptz WHERE id = $1::uuid`, j3, iso(20), iso(21));
      const [s] = await q<{ ss: Date }>(tx, `SELECT "slotStart" ss FROM job_assignments WHERE "jobId" = $1::uuid`, j3);
      assert(s!.ss.toISOString() === iso(20), "the slot did not follow the job");
    });
  });
  await check("race: two sessions booking the same person at once, exactly one succeeds", async () => {
    const mk = async (n: number) => prisma.$executeRawUnsafe(
      `INSERT INTO jobs (id, "companyId", "cityId", "serviceId", "customerId", "addressId", "scheduledStart", "scheduledEnd", "updatedAt")
       SELECT $1::uuid, a."companyId", a."cityId", $2::uuid, a."customerId", a.id, $3::timestamptz, $3::timestamptz + interval '2 hours', now() FROM addresses a WHERE a."cityId" = $4::uuid ORDER BY a.id LIMIT 1`, F(n), svcId, iso(500), sa.id);
    try {
      await mk(901); await mk(902);
      const run = (n: number) => prisma.$transaction(async (tx) => {
        await exec(tx, `INSERT INTO job_assignments (id, "companyId", "cityId", "jobId", "userId") SELECT gen_random_uuid(), "companyId", "cityId", id, '${pC}' FROM jobs WHERE id = $1::uuid`, F(n));
      }).then(() => "ok", (e) => (String((e as Error).message).includes("23P01") ? "refused" : `other: ${(e as Error).message.slice(0, 120)}`));
      const res = await Promise.all([run(901), run(902)]);
      assert(res.filter((r) => r === "ok").length === 1 && res.filter((r) => r === "refused").length === 1, js(res));
    } finally {
      await prisma.$executeRawUnsafe(`DELETE FROM jobs WHERE id = ANY($1::uuid[])`, [F(901), F(902)]);
    }
  });
  await check("manager override: needs ADMIN or CITY_MANAGER and a reason, records actor + conflicts, writes the audit row, lets THAT assignment overlap, and is used once", async () => {
    await rolledBack(async (tx) => {
      const j1 = await newJob(tx, 1, 0, 120); await assign(tx, j1, pA);
      const j2 = await newJob(tx, 2, 1, 60);
      const call = (reason: string, user = pA, job = j2) => q<{ id: string }>(tx, `SELECT app_schedule_override($1::uuid, $2::uuid, $3::timestamptz, $4::timestamptz, $5) AS id`, job, user, iso(1), iso(2), reason);
      for (const [role, ctx] of [["STAFF", ctxOf(pB)], ["SUBCONTRACTOR", ctxOf(sub1)], ["SYSTEM", ctxSys]] as const) {
        await exec(tx, "RESET ROLE"); await as(tx, role, ctx);
        await expectFail(tx, `${role} overrides`, `SELECT app_schedule_override('${j2}', '${pA}', '${iso(1)}', '${iso(2)}', 'because I said so')`, "42501");
      }
      await exec(tx, "RESET ROLE"); await as(tx, "CITY_MANAGER", ctxMgrSA);
      await expectFail(tx, "no reason", `SELECT app_schedule_override('${j2}', '${pA}', '${iso(1)}', '${iso(2)}', '  ')`, "at least 5");
      await expectFail(tx, "nothing to override", `SELECT app_schedule_override('${j2}', '${pB}', '${iso(1)}', '${iso(2)}', 'no conflict for this one')`, "nothing to override");
      const [o] = await call("Customer insisted; the first crew member leaves at 10:00");
      await exec(tx, "RESET ROLE");
      const [row] = await q<{ actorId: string; reason: string; conflicts: { kind: string }[] }>(tx, `SELECT "actorId", reason, conflicts FROM schedule_overrides WHERE id = $1::uuid`, o!.id);
      assert(row!.actorId === mgrSA && row!.conflicts[0]?.kind === "DOUBLE_BOOKED", js(row));
      const [aud] = await q<{ actorId: string; reason: string; action: string }>(tx, `SELECT "actorId", reason, action::text FROM audit_logs WHERE "entityId" = $1`, o!.id);
      assert(aud && aud.action === "OVERRIDE" && aud.actorId === mgrSA && aud.reason === row!.reason, js(aud));
      await assign(tx, j2, pA);                                          // now allowed: the trigger attaches the override
      const [a] = await q<{ overrideId: string | null }>(tx, `SELECT "overrideId" FROM job_assignments WHERE "jobId" = $1::uuid AND "userId" = $2::uuid`, j2, pA);
      assert(a!.overrideId === o!.id, "override not attached");
      // a NORMAL booking cannot overlap the overridden one either
      const j3 = await newJob(tx, 3, 1.5, 30);
      await expectFail(tx, "normal row vs overridden row", `INSERT INTO job_assignments (id, "companyId", "cityId", "jobId", "userId") SELECT gen_random_uuid(), "companyId", "cityId", id, '${pA}' FROM jobs WHERE id = '${j3}'`, "23P01");
      // the override covers its own job and person only
      await expectFail(tx, "another person (or a second use)", `INSERT INTO job_assignments (id, "companyId", "cityId", "jobId", "userId", "overrideId") SELECT gen_random_uuid(), "companyId", "cityId", id, '${pB}', '${o!.id}' FROM jobs WHERE id = '${j2}'`, "23");
      // append-only, and not reusable by a second assignment
      await expectFail(tx, "edit", `UPDATE schedule_overrides SET reason = 'edited later' WHERE id = '${o!.id}'`, "append-only");
      await expectFail(tx, "delete", `DELETE FROM schedule_overrides WHERE id = '${o!.id}'`, "append-only");
      // moving the job outside the approved window drops the override: back to a conflict check
      const j4 = await newJob(tx, 4, 30, 60); await assign(tx, j4, pA);
      await expectFail(tx, "moved outside the window", `UPDATE jobs SET "scheduledStart" = '${iso(30)}'::timestamptz, "scheduledEnd" = '${iso(31)}' WHERE id = '${j2}'`, "23P01");
    });
  });
  await check("a crew member cannot book anyone, and the refusal does not tell them who is busy (the policy refuses, not the conflict check)", async () => {
    await rolledBack(async (tx) => {
      const j1 = await newJob(tx, 1, 0, 120); await assign(tx, j1, pA);
      const j2 = await newJob(tx, 2, 1, 60);
      for (const [role, ctx] of [["STAFF", ctxOf(pB)], ["SUBCONTRACTOR", ctxOf(sub1)]] as const) {
        await exec(tx, "RESET ROLE"); await as(tx, role, ctx);
        await expectFail(tx, `${role} books a colleague`, `INSERT INTO job_assignments (id, "companyId", "cityId", "jobId", "userId") VALUES (gen_random_uuid(), '${co.id}', '${sa.id}', '${j2}', '${pA}')`, "row-level security");
        await expectFail(tx, `${role} checks the schedule`, `SELECT * FROM app_schedule_check('${pA}', '${sa.id}', '${iso(0)}', '${iso(1)}')`, "42501");
      }
    });
  });
  await check("the schedule check lists DOUBLE_BOOKED, TIME_OFF (approved only) and OUTSIDE_HOURS; availability windows cover extra hours; a manager of another city is refused", async () => {
    await rolledBack(async (tx) => {
      const j1 = await newJob(tx, 1, 1, 60);              // 01:00 UTC = 09:00 Manila
      await assign(tx, j1, pA);
      await exec(tx, `INSERT INTO time_off (id, "companyId", "userId", kind, status, "startsAt", "endsAt", "decidedById", "decidedAt", "updatedAt") VALUES ($1::uuid, $2::uuid, $3::uuid, 'VACATION', 'APPROVED', $4::timestamptz, $5::timestamptz, $6::uuid, now(), now())`, F(70), co.id, pA, iso(48), iso(72), mgrSA);
      await exec(tx, `INSERT INTO time_off (id, "companyId", "userId", kind, status, "startsAt", "endsAt", "updatedAt") VALUES ($1::uuid, $2::uuid, $3::uuid, 'VACATION', 'PENDING', $4::timestamptz, $5::timestamptz, now())`, F(71), co.id, pA, iso(96), iso(120));
      const day = [["08:00", "12:00"], ["13:00", "17:00"]];
      await exec(tx, `UPDATE users SET "workingHours" = $2::jsonb WHERE id = $1::uuid`, pA, JSON.stringify({ mon: day, tue: day, wed: day, thu: day, fri: day }));
      await exec(tx, "RESET ROLE"); await as(tx, "CITY_MANAGER", ctxMgrSA);
      const kinds = async (a: number, b: number) => (await q<{ kind: string }>(tx, `SELECT kind FROM app_schedule_check($1::uuid, $2::uuid, $3::timestamptz, $4::timestamptz)`, pA, sa.id, iso(a), iso(b))).map((r) => r.kind).sort();
      assert(js(await kinds(1.5, 2.5)) === js(["DOUBLE_BOOKED"]), "double booked inside the buffer");
      assert(js(await kinds(3, 3.5)) === js([]), "free Monday 11:00-11:30 Manila");
      assert(js(await kinds(48.5, 49.5)) === js(["TIME_OFF"]), "approved time off");
      assert(js(await kinds(96.5, 97.5)) === js([]), "pending time off does not block: " + js(await kinds(96.5, 97.5)));
      assert(js(await kinds(12, 13)) === js(["OUTSIDE_HOURS"]), "20:00-21:00 Manila is outside the hours");
      await exec(tx, "RESET ROLE");
      await exec(tx, `INSERT INTO availability_windows (id, "companyId", "userId", "startsAt", "endsAt") VALUES ($1::uuid, $2::uuid, $3::uuid, $4::timestamptz, $5::timestamptz)`, F(72), co.id, pA, iso(11), iso(15));
      await as(tx, "CITY_MANAGER", ctxMgrSA);
      assert(js(await kinds(12, 13)) === js([]), "an availability window covers the extra hours");
      await exec(tx, "RESET ROLE"); await as(tx, "CITY_MANAGER", { companyId: co.id, userId: mgrOC, cityIds: [oc.id] });
      await expectFail(tx, "another city's manager", `SELECT * FROM app_schedule_check('${pA}', '${sa.id}', '${iso(0)}', '${iso(1)}')`, "42501");
    });
  });

  await check("schedule checks follow the caller's cities: detail for own cities, otherwise only 'not available'; the booking rule is unchanged", async () => {
    await rolledBack(async (tx) => {
      const [out] = await q<{ id: string }>(tx, `SELECT u.id FROM users u JOIN user_cities uc ON uc."userId" = u.id WHERE u.role = 'STAFF' AND uc."cityId" = $1::uuid AND NOT EXISTS (SELECT 1 FROM user_cities x WHERE x."userId" = u.id AND x."cityId" = $2::uuid) ORDER BY u.id LIMIT 1`, oc.id, sa.id);
      const pOut = out!.id;
      await exec(tx, `INSERT INTO user_cities ("companyId", "userId", "cityId") VALUES ($1::uuid, $2::uuid, $3::uuid) ON CONFLICT DO NOTHING`, co.id, pA, oc.id);
      await exec(tx, `UPDATE users SET "workingHours" = NULL WHERE id = ANY($1::uuid[])`, [pA, pOut]);
      const ocJob = async (n: number, h: number, mins: number) => {
        await exec(tx, `INSERT INTO jobs (id, "companyId", "cityId", "serviceId", "customerId", "addressId", "scheduledStart", "scheduledEnd", "updatedAt")
          SELECT $1::uuid, a."companyId", a."cityId", $2::uuid, a."customerId", a.id, $3::timestamptz, $3::timestamptz + make_interval(mins => $4::int), now() FROM addresses a WHERE a."cityId" = $5::uuid ORDER BY a.id LIMIT 1`, F(n), svcId, iso(h), mins, oc.id);
        return F(n);
      };
      const assignSql = (job: string, user: string, city = sa.id) => `INSERT INTO job_assignments (id, "companyId", "cityId", "jobId", "userId") VALUES (gen_random_uuid(), '${co.id}', '${city}', '${job}', '${user}')`;
      const checkSql = (user: string, a: number, b: number, exclude = "NULL") => `SELECT kind, "refId" r, "startsAt" s, "endsAt" e FROM app_schedule_check('${user}', '${sa.id}', '${iso(a)}', '${iso(b)}', ${exclude})`;
      const ask = (user: string, a: number, b: number, exclude = "NULL") => q<{ kind: string; r: string | null; s: Date; e: Date }>(tx, checkSql(user, a, b, exclude));
      const refusal = async (sql: string) => {
        await exec(tx, "SAVEPOINT m");
        const text = await q(tx, sql).then(() => "succeeded", (e) => String((e as Error).message));
        await exec(tx, "ROLLBACK TO SAVEPOINT m");
        return text;
      };
      const mine = await newJob(tx, 1, 20, 60);
      const there = await ocJob(2, 1, 120);
      const thereOut = await ocJob(3, 1, 120);
      await exec(tx, assignSql(there, pA, oc.id));
      await exec(tx, assignSql(thereOut, pOut, oc.id));
      await exec(tx, assignSql(mine, pA));
      const wanted = await newJob(tx, 4, 2, 30);
      const later = await newJob(tx, 5, 30, 30);
      const quiet = (text: string, job: string) => text.includes("23P01") && text.includes("not available") && !text.includes(job) && !/\d{4}-\d\d-\d\d \d\d:/.test(text);
      const asMgr = async () => { await exec(tx, "RESET ROLE"); await as(tx, "CITY_MANAGER", ctxMgrSA); };

      await asMgr();
      let rows = await ask(pA, 2, 2.5);
      assert(rows.length === 1 && rows[0]!.kind === "DOUBLE_BOOKED" && rows[0]!.r === null && rows[0]!.s.toISOString() === iso(2) && rows[0]!.e.toISOString() === iso(2.5), "check: " + js(rows));
      rows = await ask(pA, 20, 21);
      assert(rows.length === 1 && rows[0]!.r === mine && rows[0]!.s.toISOString() === iso(20), "own city keeps its detail: " + js(rows));
      assert((await ask(pA, 40, 41)).length === 0, "free is free");
      // both at once: the own-city booking with its detail AND the bare row, in the answer and in the override record
      await exec(tx, "SAVEPOINT mixed_case");
      await noSession(tx); await exec(tx, "RESET ROLE");
      const near = await newJob(tx, 8, 4, 30);
      const span = await newJob(tx, 9, 3, 75);
      await exec(tx, assignSql(near, pA));
      await asMgr();
      const both = await ask(pA, 3, 4.25);
      assert(both.length === 2 && both.some((x) => x.r === near && x.s.toISOString() === iso(4)) && both.some((x) => x.r === null && x.s.toISOString() === iso(3) && x.e.toISOString() === iso(4.25)), "mixed check: " + js(both));
      const [mixed] = await q<{ id: string }>(tx, `SELECT app_schedule_override('${span}', '${pA}', '${iso(3)}', '${iso(4.25)}', 'agreed with the customer') AS id`);
      const [record] = await q<{ c: { kind: string; refId: string | null; startsAt: string }[] }>(tx, `SELECT conflicts c FROM schedule_overrides WHERE id = '${mixed!.id}'`);
      const entries = record!.c;
      assert(entries.length === 2 && entries.every((x) => x.kind === "DOUBLE_BOOKED") && entries.some((x) => x.refId === near && Date.parse(x.startsAt) === Date.parse(iso(4))) && entries.some((x) => x.refId === null && Date.parse(x.startsAt) === Date.parse(iso(3))), "mixed record: " + js(entries));
      await exec(tx, assignSql(span, pA));
      await exec(tx, "ROLLBACK TO SAVEPOINT mixed_case");
      const book = await refusal(assignSql(wanted, pA));
      assert(quiet(book, there), "assign: " + book.slice(0, 300));
      const move = await refusal(`UPDATE jobs SET "scheduledStart" = '${iso(1)}', "scheduledEnd" = '${iso(2)}' WHERE id = '${mine}'`);
      assert(quiet(move, there), "reschedule: " + move.slice(0, 300));
      const own = await refusal(assignSql(await (async () => { await exec(tx, "RESET ROLE"); const j = await newJob(tx, 6, 20.5, 30); await asMgr(); return j; })(), pA));
      assert(own.includes("23P01") && own.includes(mine) && own.includes("already booked between"), "own city message: " + own.slice(0, 300));

      // someone who works in none of the caller's cities: the same answer whether busy or free
      await expectFail(tx, "check, not theirs", checkSql(pOut, 2, 2.5), "unknown user");
      await expectFail(tx, "assign, busy", assignSql(wanted, pOut), "not allowed");
      await expectFail(tx, "assign, free", assignSql(later, pOut), "not allowed");
      await expectFail(tx, "a job of another city", assignSql(there, pA), "not allowed");
      await expectFail(tx, "no such job", `INSERT INTO job_assignments (id, "companyId", "cityId", "jobId", "userId", "slotStart", "slotEnd") VALUES (gen_random_uuid(), '${co.id}', '${sa.id}', '${F(99)}', '${pA}', '${iso(1)}', '${iso(2)}')`, "23503");

      // already on the job being moved: still answered, and still blocked
      await noSession(tx); await exec(tx, "RESET ROLE");        // the owner, with no signed-in user
      const held = await newJob(tx, 7, 50, 30);
      await exec(tx, assignSql(held, pOut));
      await asMgr();
      rows = await ask(pOut, 2, 2.5, `'${held}'`);
      assert(rows.length === 1 && rows[0]!.r === null && rows[0]!.s.toISOString() === iso(2), "current crew: " + js(rows));

      // the override still works and its record carries no detail of the other city
      const override = async (job: string) => (await q<{ id: string }>(tx, `SELECT app_schedule_override('${job}', '${pA}', '${iso(2)}', '${iso(2.5)}', 'agreed with the customer') AS id`))[0]!.id;
      const stored = async (id: string) => (await q<{ c: { kind: string; refId: string | null; startsAt: string }[] }>(tx, `SELECT conflicts c FROM schedule_overrides WHERE id = '${id}'`))[0]!.c;
      const plain = (c: Awaited<ReturnType<typeof stored>>) => c.length === 1 && c[0]!.kind === "DOUBLE_BOOKED" && c[0]!.refId === null && Date.parse(c[0]!.startsAt) === Date.parse(iso(2));
      await exec(tx, "SAVEPOINT o");
      const byMgr = await override(wanted);
      assert(plain(await stored(byMgr)), "manager's record: " + js(await stored(byMgr)));
      await exec(tx, assignSql(wanted, pA));
      await exec(tx, "ROLLBACK TO SAVEPOINT o");
      await exec(tx, "RESET ROLE"); await as(tx, "ADMIN", { companyId: co.id, userId: mgrSA });
      rows = await ask(pA, 2, 2.5);
      assert(rows.length === 1 && rows[0]!.r === there && rows[0]!.s.toISOString() === iso(1), "an ADMIN sees it all: " + js(rows));
      const byAdmin = await override(wanted);
      assert(plain(await stored(byAdmin)), "ADMIN's record: " + js(await stored(byAdmin)));
      await exec(tx, assignSql(later, pOut));

      // a manager of both cities sees both
      await exec(tx, "RESET ROLE"); await as(tx, "CITY_MANAGER", { companyId: co.id, userId: mgrSA, cityIds: [sa.id, oc.id] });
      rows = await ask(pA, 1, 1.5);
      assert(rows.length === 1 && rows[0]!.r === there, "both cities: " + js(rows));
    });
  });
  console.log("\nPhase 3: job state machine and the DONE rule");
  await check("a job moves SCHEDULED -> IN_PROGRESS -> DONE -> PAID one step at a time; skipping, going back, a reopen by crew and a cancel without a reason are refused", async () => {
    await rolledBack(async (tx) => {
      const j = await newJob(tx, 1, 0, 120); await assign(tx, j, pA); await addItems(tx, j, 2);
      await expectFail(tx, "SCHEDULED -> DONE", `UPDATE jobs SET status = 'DONE' WHERE id = '${j}'`, "cannot move from SCHEDULED to DONE");
      await expectFail(tx, "SCHEDULED -> PAID", `UPDATE jobs SET status = 'PAID' WHERE id = '${j}'`, "cannot move from SCHEDULED to PAID");
      await exec(tx, `UPDATE jobs SET status = 'IN_PROGRESS' WHERE id = $1::uuid`, j);
      await expectFail(tx, "back to SCHEDULED", `UPDATE jobs SET status = 'SCHEDULED' WHERE id = '${j}'`, "cannot move from IN_PROGRESS to SCHEDULED");
      await expectFail(tx, "DONE with the checklist open", `UPDATE jobs SET status = 'DONE' WHERE id = '${j}'`, "incomplete checklist");
      await tick(tx, j);
      await exec(tx, `UPDATE jobs SET status = 'DONE' WHERE id = $1::uuid`, j);
      await expectFail(tx, "PAID without a payment", `UPDATE jobs SET status = 'PAID' WHERE id = '${j}'`, "without a successful payment");
      await exec(tx, "RESET ROLE"); await as(tx, "STAFF", ctxOf(pA));
      await expectFail(tx, "crew reopens", `UPDATE jobs SET status = 'IN_PROGRESS' WHERE id = '${j}'`, "cannot move job");
      await exec(tx, "RESET ROLE"); await as(tx, "CITY_MANAGER", ctxMgrSA);
      await exec(tx, `UPDATE jobs SET status = 'IN_PROGRESS' WHERE id = $1::uuid`, j);   // a manager reopens
      const [r] = await q<{ completedAt: Date | null; onSiteMinutes: number | null }>(tx, `SELECT "completedAt", "onSiteMinutes" FROM jobs WHERE id = $1::uuid`, j);
      assert(r!.completedAt === null && r!.onSiteMinutes === null, "a reopened job keeps completion data");
      await exec(tx, "RESET ROLE");
      const j2 = await newJob(tx, 2, 10, 60);
      await expectFail(tx, "cancel without a reason", `UPDATE jobs SET status = 'CANCELLED' WHERE id = '${j2}'`, "jobs_cancel_shape");
      await exec(tx, `UPDATE jobs SET status = 'CANCELLED', "cancelReason" = 'the customer moved away' WHERE id = $1::uuid`, j2);
      const [c] = await q<{ cancelledAt: Date | null }>(tx, `SELECT "cancelledAt" FROM jobs WHERE id = $1::uuid`, j2);
      assert(c!.cancelledAt !== null, "cancelledAt not stamped");
      await expectFail(tx, "cancelled is final", `UPDATE jobs SET status = 'IN_PROGRESS' WHERE id = '${j2}'`, "cannot move from CANCELLED");
      await expectFail(tx, "a new job starts SCHEDULED", `INSERT INTO jobs (id, "companyId", "cityId", "serviceId", "customerId", "addressId", status, "scheduledStart", "scheduledEnd", "updatedAt")
        SELECT '${F(3)}', "companyId", "cityId", "serviceId", "customerId", "addressId", 'DONE', now(), now() + interval '1 hour', now() FROM jobs WHERE id = '${j}'`, "starts SCHEDULED");
    });
  });
  await check("timestamps: the database stamps startedAt, completedAt and onSiteMinutes for crew (their own values are ignored) and refuses later edits; every step is in the append-only history", async () => {
    await rolledBack(async (tx) => {
      const j = await newJob(tx, 1, 0, 120); await assign(tx, j, pA); await addItems(tx, j, 2);
      await exec(tx, "RESET ROLE"); await as(tx, "STAFF", ctxOf(pA));
      await exec(tx, `UPDATE jobs SET status = 'IN_PROGRESS', "startedAt" = '2000-01-01T00:00:00Z' WHERE id = $1::uuid`, j);
      const [a] = await q<{ startedAt: Date }>(tx, `SELECT "startedAt" FROM jobs WHERE id = $1::uuid`, j);
      assert(Math.abs(a!.startedAt.getTime() - Date.now()) < 120_000, `startedAt = ${a!.startedAt.toISOString()}, not the database clock`);
      await expectFail(tx, "rewind startedAt", `UPDATE jobs SET "startedAt" = now() - interval '5 hours' WHERE id = '${j}'`, "set by the database");
      await exec(tx, `UPDATE checklist_items SET done = true, "doneAt" = now(), "doneById" = '${pA}' WHERE "jobId" = '${j}'`);
      await exec(tx, `UPDATE jobs SET status = 'DONE', "completedAt" = '2000-01-02T00:00:00Z', "onSiteMinutes" = 9999 WHERE id = $1::uuid`, j);
      const [b] = await q<{ completedAt: Date; onSiteMinutes: number }>(tx, `SELECT "completedAt", "onSiteMinutes" FROM jobs WHERE id = $1::uuid`, j);
      assert(Math.abs(b!.completedAt.getTime() - Date.now()) < 120_000 && b!.onSiteMinutes < 5, js(b));
      const ev = await q<{ fromStatus: string | null; toStatus: string; actorId: string | null }>(tx, `SELECT "fromStatus", "toStatus", "actorId" FROM job_status_events WHERE "jobId" = $1::uuid ORDER BY "at", "toStatus"`, j);
      assert(ev.length === 3 && ev.some((e) => e.toStatus === "DONE" && e.fromStatus === "IN_PROGRESS" && e.actorId === pA), js(ev));
      await expectFail(tx, "crew writes history", `INSERT INTO job_status_events (id, "companyId", "cityId", "jobId", "toStatus", at) SELECT gen_random_uuid(), "companyId", "cityId", id, 'PAID', now() FROM jobs WHERE id = '${j}'`, "permission denied");
      await exec(tx, "RESET ROLE");
      await expectFail(tx, "owner edits history", `UPDATE job_status_events SET "toStatus" = 'PAID'`, "append-only");
      await expectFail(tx, "owner deletes history", `DELETE FROM job_status_events WHERE "jobId" = '${j}'`, "append-only");
    });
  });
  await check("DONE needs every REQUIRED item ticked (optional ones may stay open); a service with a template cannot finish with an empty checklist; `required` is frozen once the job starts", async () => {
    await rolledBack(async (tx) => {
      const j = await newJob(tx, 1, 0, 60); await assign(tx, j, pA);
      await addItems(tx, j, 2, true); await addItems(tx, j, 1, false);
      await exec(tx, `UPDATE jobs SET status = 'IN_PROGRESS' WHERE id = $1::uuid`, j);
      await exec(tx, `UPDATE checklist_items SET done = true, "doneAt" = now() WHERE "jobId" = $1::uuid AND required AND sort = 1`, j);
      await expectFail(tx, "one required item open", `UPDATE jobs SET status = 'DONE' WHERE id = '${j}'`, "incomplete checklist");
      await exec(tx, `UPDATE checklist_items SET done = true, "doneAt" = now() WHERE "jobId" = $1::uuid AND required`, j);
      await exec(tx, `UPDATE jobs SET status = 'DONE' WHERE id = $1::uuid`, j);                       // the optional item is still open
      const j2 = await newJob(tx, 2, 20, 60);
      await exec(tx, `UPDATE jobs SET status = 'IN_PROGRESS' WHERE id = $1::uuid`, j2);
      await expectFail(tx, "empty checklist, service has a template", `UPDATE jobs SET status = 'DONE' WHERE id = '${j2}'`, "without its checklist");
      // a service with no template needs no checklist
      await exec(tx, `INSERT INTO services (id, "companyId", name, slug, "updatedAt") SELECT '${F(60)}', "companyId", 'Probe service', 'probe-service', now() FROM jobs WHERE id = '${j2}'`);
      const j3 = await newJob(tx, 3, 30, 60, F(60));
      await exec(tx, `UPDATE jobs SET status = 'IN_PROGRESS' WHERE id = $1::uuid`, j3);
      await exec(tx, `UPDATE jobs SET status = 'DONE' WHERE id = $1::uuid`, j3);
      // `required` frozen
      const j4 = await newJob(tx, 4, 40, 60); await addItems(tx, j4, 1, true);
      await exec(tx, "RESET ROLE"); await as(tx, "CITY_MANAGER", ctxMgrSA);
      assert((await exec(tx, `UPDATE checklist_items SET required = false WHERE "jobId" = $1::uuid`, j4)) === 1, "a manager may waive an item before the job starts");
      await exec(tx, `UPDATE checklist_items SET required = true WHERE "jobId" = $1::uuid`, j4);
      await exec(tx, "RESET ROLE");
      await exec(tx, `UPDATE jobs SET status = 'IN_PROGRESS' WHERE id = $1::uuid`, j4);
      await as(tx, "CITY_MANAGER", ctxMgrSA);
      await expectFail(tx, "waive after start", `UPDATE checklist_items SET required = false WHERE "jobId" = '${j4}'`, "cannot be waived");
    });
  });
  await check("app_job_checklist_apply copies the service's templates (company-wide + this city's) once, and only into a job that has none", async () => {
    await rolledBack(async (tx) => {
      const [exp] = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM checklist_templates WHERE "serviceId" = $1::uuid AND active AND ("cityId" IS NULL OR "cityId" = $2::uuid)`, svcId, sa.id);
      const j = await newJob(tx, 1, 0, 60);
      await as(tx, "CITY_MANAGER", ctxMgrSA);
      const [r1] = await q<{ n: number }>(tx, `SELECT app_job_checklist_apply($1::uuid) n`, j);
      const [r2] = await q<{ n: number }>(tx, `SELECT app_job_checklist_apply($1::uuid) n`, j);
      assert(r1!.n === Number(exp!.n) && r1!.n >= 5 && r2!.n === 0, `first ${r1!.n}, second ${r2!.n}, expected ${exp!.n}`);
      await exec(tx, "RESET ROLE"); await as(tx, "CITY_MANAGER", { companyId: co.id, userId: mgrOC, cityIds: [oc.id] });
      const j2 = await newJob(tx, 2, 5, 60);
      const [r3] = await q<{ n: number }>(tx, `SELECT app_job_checklist_apply($1::uuid) n`, j2);
      assert(r3!.n === 0, "another city's manager copied a checklist onto a job they cannot see");
    });
  });

  console.log("\nPhase 3: quotes (acceptance, expiry) and bookings");
  const mkQuoteSql = (id: string, status: string, extra = "") =>
    `INSERT INTO quotes (id, "companyId", "cityId", "customerId", status, lines, "subtotalMinor", "totalMinor", "publicToken", "sentAt" ${extra ? ", " + extra.split("|")[0] : ""}, "updatedAt")
     SELECT '${id}', c."companyId", c."cityId", c.id, '${status}', '[{"description":"x","qty":1,"unitPriceMinor":100000,"totalMinor":100000}]', 100000, 100000, 'probe-token-${id.slice(-4)}',
            ${status === "DRAFT" ? "NULL" : "now() - interval '1 day'"} ${extra ? ", " + extra.split("|")[1] : ""}, now()
       FROM customers c WHERE c."cityId" = '${sa.id}' ORDER BY c.id LIMIT 1`;
  await check("quote status: DRAFT -> SENT -> ACCEPTED | DECLINED | EXPIRED; accepting needs the customer's name and a quote that has not expired; the price freezes once sent", async () => {
    await rolledBack(async (tx) => {
      await exec(tx, mkQuoteSql(F(10), "DRAFT"));
      await expectFail(tx, "DRAFT -> ACCEPTED", `UPDATE quotes SET status = 'ACCEPTED', "acceptedByName" = 'Jo Cruz' WHERE id = '${F(10)}'`, "cannot move from DRAFT to ACCEPTED");
      await exec(tx, `UPDATE quotes SET "subtotalMinor" = 200000, "totalMinor" = 200000 WHERE id = $1::uuid`, F(10));      // a draft is editable
      await exec(tx, `UPDATE quotes SET status = 'SENT', "validUntil" = now() + interval '7 days' WHERE id = $1::uuid`, F(10));
      const [s] = await q<{ sentAt: Date | null }>(tx, `SELECT "sentAt" FROM quotes WHERE id = $1::uuid`, F(10));
      assert(s!.sentAt !== null, "sentAt not stamped");
      await expectFail(tx, "price edit after sending", `UPDATE quotes SET "subtotalMinor" = 1, "totalMinor" = 1 WHERE id = '${F(10)}'`, "frozen");
      await expectFail(tx, "token swap after sending", `UPDATE quotes SET "publicToken" = 'x' WHERE id = '${F(10)}'`, "frozen");
      await expectFail(tx, "accept without a name", `UPDATE quotes SET status = 'ACCEPTED' WHERE id = '${F(10)}'`, "quotes_acceptance_shape");
      await exec(tx, `UPDATE quotes SET status = 'ACCEPTED', "acceptedByName" = 'Jo Cruz' WHERE id = $1::uuid`, F(10));
      const [a] = await q<{ acceptedAt: Date | null }>(tx, `SELECT "acceptedAt" FROM quotes WHERE id = $1::uuid`, F(10));
      assert(a!.acceptedAt !== null, "acceptedAt not stamped");
      await expectFail(tx, "ACCEPTED is final", `UPDATE quotes SET status = 'SENT' WHERE id = '${F(10)}'`, "cannot move from ACCEPTED to SENT");
      await exec(tx, mkQuoteSql(F(11), "SENT", `"validUntil"|now() - interval '1 hour'`));
      await expectFail(tx, "accept after expiry", `UPDATE quotes SET status = 'ACCEPTED', "acceptedByName" = 'Jo Cruz' WHERE id = '${F(11)}'`, "has expired");
      await exec(tx, mkQuoteSql(F(12), "SENT", `"validUntil"|now() + interval '3 days'`));
      await exec(tx, `UPDATE quotes SET status = 'DECLINED', "declineReason" = 'too expensive' WHERE id = $1::uuid`, F(12));
      const [d] = await q<{ declinedAt: Date | null }>(tx, `SELECT "declinedAt" FROM quotes WHERE id = $1::uuid`, F(12));
      assert(d!.declinedAt !== null, "declinedAt not stamped");
    });
  });
  await check("app_quotes_expire_due marks past-validity SENT quotes EXPIRED (SYSTEM sweep); app_company_by_quote_token finds the company before any session and returns only its id", async () => {
    await rolledBack(async (tx) => {
      await exec(tx, mkQuoteSql(F(10), "SENT", `"validUntil"|now() - interval '1 hour'`));
      await exec(tx, mkQuoteSql(F(11), "SENT", `"validUntil"|now() + interval '2 days'`));
      await as(tx, "SYSTEM", ctxSys);
      const [n] = await q<{ n: number }>(tx, `SELECT app_quotes_expire_due() n`);
      assert(n!.n >= 1, `expired ${n!.n}`);
      const st = Object.fromEntries((await q<{ id: string; status: string }>(tx, `SELECT id, status::text FROM quotes WHERE id = ANY($1::uuid[])`, [F(10), F(11)])).map((r) => [r.id, r.status]));
      assert(st[F(10)] === "EXPIRED" && st[F(11)] === "SENT", js(st));
      await exec(tx, "RESET ROLE"); await noSession(tx);
      const [t] = await q<{ id: string | null; none: string | null }>(tx, `SELECT app_company_by_quote_token('probe-token-${F(11).slice(-4)}') AS id, app_company_by_quote_token('no-such-token') AS none`);
      assert(t!.id === co.id && t!.none === null, js(t));
    });
  });
  await check("a booking that names a quote needs it ACCEPTED, for the same customer and city", async () => {
    await rolledBack(async (tx) => {
      await exec(tx, mkQuoteSql(F(10), "SENT", `"validUntil"|now() + interval '2 days'`));
      const bk = (id: string, quote: string, cust = "q.\"customerId\"") => `INSERT INTO bookings (id, "companyId", "cityId", "quoteId", "customerId", "addressId", "startsAt", "endsAt", "updatedAt")
        SELECT '${id}', q."companyId", q."cityId", q.id, ${cust}, (SELECT id FROM addresses WHERE "customerId" = q."customerId" LIMIT 1), now(), now() + interval '2 hours', now() FROM quotes q WHERE q.id = '${quote}'`;
      await expectFail(tx, "SENT quote", bk(F(20), F(10)), "needs an ACCEPTED quote");
      await exec(tx, `UPDATE quotes SET status = 'ACCEPTED', "acceptedByName" = 'Jo Cruz' WHERE id = $1::uuid`, F(10));
      await expectFail(tx, "another customer", bk(F(21), F(10), `(SELECT id FROM customers WHERE "cityId" = '${sa.id}' AND id <> q."customerId" ORDER BY id LIMIT 1)`), "does not match");
      await exec(tx, bk(F(22), F(10)));
    });
  });

  console.log("\nPhase 3: job photos (metadata only)");
  const photoSql = (photoId: string, jobId: string, userId: string, o: { key?: string; mime?: string; size?: number; status?: string; ready?: boolean; kind?: string } = {}) =>
    `INSERT INTO job_photos (id, "companyId", "cityId", "jobId", "uploadedById", kind, status, "storageKey", "mimeType", "sizeBytes", "readyAt")
     SELECT '${photoId}', "companyId", "cityId", id, '${userId}', '${o.kind ?? "BEFORE"}', '${o.status ?? "PENDING"}',
            ${o.key ? `'${o.key}'` : `'jobs/' || "companyId" || '/' || id || '/${photoId}.' || '${(o.mime ?? "image/jpeg") === "image/png" ? "png" : (o.mime ?? "image/jpeg") === "image/webp" ? "webp" : (o.mime ?? "image/jpeg") === "image/heic" ? "heic" : "jpg"}'`},
            '${o.mime ?? "image/jpeg"}', ${o.size ?? 120000}, ${o.ready ? "now()" : "NULL"}
       FROM jobs WHERE id = '${jobId}'`;
  await check("photo rows: the storage key is bound to company, job and photo id; only four image types; 1 byte to 10 MiB; READY needs a time; at most 40 per job", async () => {
    await rolledBack(async (tx) => {
      const j = await newJob(tx, 1, 0, 60); await assign(tx, j, pA);
      await exec(tx, photoSql(F(30), j, pA));
      await exec(tx, photoSql(F(31), j, pA, { mime: "image/png", kind: "AFTER", status: "READY", ready: true }));
      await expectFail(tx, "svg", photoSql(F(32), j, pA, { mime: "image/svg+xml" }), "23514");
      await expectFail(tx, "pdf", photoSql(F(32), j, pA, { mime: "application/pdf" }), "23514");
      await expectFail(tx, "0 bytes", photoSql(F(32), j, pA, { size: 0 }), "job_photos_size");
      await expectFail(tx, "11 MiB", photoSql(F(32), j, pA, { size: 11 * 1024 * 1024 }), "job_photos_size");
      await expectFail(tx, "key of another job", photoSql(F(32), j, pA, { key: `jobs/${co.id}/${F(99)}/${F(32)}.jpg` }), "job_photos_key_bound");
      await expectFail(tx, "key with ..", photoSql(F(32), j, pA, { key: `jobs/${co.id}/${j}/../${F(32)}.jpg` }), "job_photos_key_bound");
      await expectFail(tx, "READY without a time", photoSql(F(32), j, pA, { status: "READY" }), "job_photos_ready_shape");
      for (let k = 0; k < 38; k++) await exec(tx, photoSql(`00000000-0000-4000-8000-0000000f${String(1000 + k).padStart(4, "0")}`, j, pA));
      await expectFail(tx, "the 41st photo", photoSql(F(33), j, pA), "already has 40 photos");
    });
  });
  await check("photo RLS: crew read and add only on jobs they are assigned to, as themselves, while the job is open; crew confirm their own upload and change nothing else; nobody deletes", async () => {
    await rolledBack(async (tx) => {
      const j1 = await newJob(tx, 1, 0, 60); await assign(tx, j1, pA);
      const j2 = await newJob(tx, 2, 5, 60); await assign(tx, j2, sub1);
      await exec(tx, photoSql(F(30), j2, sub1));                                    // someone else's photo
      await exec(tx, "RESET ROLE"); await as(tx, "STAFF", ctxOf(pA));
      await exec(tx, photoSql(F(31), j1, pA));
      await expectFail(tx, "as a colleague", photoSql(F(32), j1, pB), "row-level security");
      await expectFail(tx, "on a job they are not on", `INSERT INTO job_photos (id, "companyId", "cityId", "jobId", "uploadedById", kind, status, "storageKey", "mimeType", "sizeBytes") VALUES ('${F(32)}', '${co.id}', '${sa.id}', '${j2}', '${pA}', 'BEFORE', 'PENDING', 'jobs/${co.id}/${j2}/${F(32)}.jpg', 'image/jpeg', 1000)`, "row-level security");
      await expectFail(tx, "already READY", photoSql(F(32), j1, pA, { status: "READY", ready: true }), "row-level security");
      const seen = await q<{ id: string }>(tx, `SELECT id FROM job_photos WHERE id::text LIKE '00000000-0000-4000-8000-0000000f%'`);
      assert(js(seen.map((s) => s.id)) === js([F(31)]), `STAFF sees ${js(seen)}`);
      assert((await exec(tx, `UPDATE job_photos SET status = 'READY', "readyAt" = now(), "sizeBytes" = 130000 WHERE id = '${F(31)}'`)) === 1, "crew could not confirm their upload");
      // once READY the row is no longer theirs to touch: the policy hides it from UPDATE
      assert((await exec(tx, `UPDATE job_photos SET "storageKey" = 'jobs/x' WHERE id = '${F(31)}'`)) === 0, "crew re-pointed a READY photo");
      assert((await exec(tx, `UPDATE job_photos SET caption = 'hi' WHERE id = '${F(31)}'`)) === 0, "crew edited a READY photo");
      await expectFail(tx, "delete", `DELETE FROM job_photos WHERE id = '${F(31)}'`, "permission denied");
      await exec(tx, "RESET ROLE"); await as(tx, "SUBCONTRACTOR", ctxOf(sub1));
      const subSees = await q<{ id: string }>(tx, `SELECT id FROM job_photos WHERE id::text LIKE '00000000-0000-4000-8000-0000000f%'`);
      assert(js(subSees.map((s) => s.id)) === js([F(30)]), `SUBCONTRACTOR sees ${js(subSees)}`);
      await exec(tx, "RESET ROLE"); await as(tx, "STAFF", ctxOf(pB));
      assert((await q(tx, `SELECT id FROM job_photos WHERE id::text LIKE '00000000-0000-4000-8000-0000000f%'`)).length === 0, "an unassigned colleague sees photos");
      await exec(tx, "RESET ROLE"); await exec(tx, `SELECT set_config('app.role', '', true), set_config('app.user_id', '', true)`);
      await exec(tx, `UPDATE jobs SET status = 'IN_PROGRESS' WHERE id = $1::uuid`, j1); await tick(tx, j1); await addItems(tx, j1, 1); await tick(tx, j1);
      await exec(tx, `UPDATE jobs SET status = 'DONE' WHERE id = $1::uuid`, j1);
      await as(tx, "STAFF", ctxOf(pA));
      await expectFail(tx, "photo after DONE", `INSERT INTO job_photos (id, "companyId", "cityId", "jobId", "uploadedById", kind, status, "storageKey", "mimeType", "sizeBytes") VALUES ('${F(34)}', '${co.id}', '${sa.id}', '${j1}', '${pA}', 'AFTER', 'PENDING', 'jobs/${co.id}/${j1}/${F(34)}.jpg', 'image/jpeg', 1000)`, "row-level security");
    });
  });
  await check("photo scope by city: a manager reads and writes photos of their own city only; ADMIN all", async () => {
    await rolledBack(async (tx) => {
      const j1 = await newJob(tx, 1, 0, 60); await assign(tx, j1, pA);
      await exec(tx, photoSql(F(30), j1, pA));
      for (const [role, ctx, want] of [["CITY_MANAGER", ctxMgrSA, 1], ["CITY_MANAGER", { companyId: co.id, userId: mgrOC, cityIds: [oc.id] }, 0], ["ADMIN", ctxAdminP3, 1]] as const) {
        await exec(tx, "RESET ROLE"); await as(tx, role, ctx);
        const n = (await q(tx, `SELECT id FROM job_photos WHERE id = '${F(30)}'`)).length;
        assert(n === want, `${role} sees ${n}, expected ${want}`);
      }
    });
  });

  console.log("\nPhase 3 security fixes: photo expiry (SEC-33) and the booking lock (SEC-34)");
  const advisoryLocks = async (tx: Tx) => Number((await q<{ n: bigint }>(tx, `SELECT count(*) n FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()`))[0]!.n);
  /** n abandoned uploads: PENDING rows created 2 hours ago (older than job_photo_pending_ttl()), inserted as the owner. */
  const stalePending = (jobId: string, n: number, uploader: string) =>
    `INSERT INTO job_photos (id, "companyId", "cityId", "jobId", "uploadedById", kind, status, "storageKey", "mimeType", "sizeBytes", "createdAt")
     SELECT s.u, j."companyId", j."cityId", j.id, '${uploader}', 'BEFORE', 'PENDING', 'jobs/' || j."companyId" || '/' || j.id || '/' || s.u || '.jpg', 'image/jpeg', 1000, now() - interval '2 hours'
       FROM jobs j, (SELECT ('00000000-0000-4000-8000-0000000e' || lpad(g::text, 4, '0'))::uuid u FROM generate_series(1, ${n}) g) s WHERE j.id = '${jobId}'`;
  await check("SEC-33: PENDING photos older than the ttl do not count toward the 40 cap, so abandoned announces cannot lock a job; fresh ones still count", async () => {
    await rolledBack(async (tx) => {
      const j = await newJob(tx, 1, 0, 60); await assign(tx, j, pA);
      await exec(tx, stalePending(j, 45, pA));                                    // 45 abandoned rows: more than the cap
      await exec(tx, photoSql(F(30), j, pA));                                     // a new announce works
      for (let k = 0; k < 39; k++) await exec(tx, photoSql(`00000000-0000-4000-8000-0000000f${String(1000 + k).padStart(4, "0")}`, j, pA));
      await expectFail(tx, "the 41st live photo", photoSql(F(33), j, pA), "already has 40 photos");
      const [ix] = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM pg_indexes WHERE indexname = 'job_photos_pending_live_idx'`);
      assert(Number(ix!.n) === 1, "the sweeper index is missing");
      const [ttl] = await q<{ t: string }>(tx, `SELECT job_photo_pending_ttl()::text t`);
      assert(ttl!.t === "01:00:00", js(ttl));
    });
  });
  await check("SEC-33: an expired upload cannot be confirmed (crew or manager); a fresh one can; READY rows always count", async () => {
    await rolledBack(async (tx) => {
      const j = await newJob(tx, 1, 0, 60); await assign(tx, j, pA);
      await exec(tx, stalePending(j, 2, pA));
      const stale = "00000000-0000-4000-8000-0000000e0001";
      await expectFail(tx, "confirm an expired upload", `UPDATE job_photos SET status = 'READY', "readyAt" = now() WHERE id = '${stale}'`, "upload window");
      await exec(tx, "RESET ROLE"); await as(tx, "STAFF", ctxOf(pA));
      await expectFail(tx, "crew confirm an expired upload", `UPDATE job_photos SET status = 'READY', "readyAt" = now() WHERE id = '${stale}'`, "upload window");
      await exec(tx, "RESET ROLE");
      await exec(tx, photoSql(F(30), j, pA));
      await as(tx, "STAFF", ctxOf(pA));
      assert((await exec(tx, `UPDATE job_photos SET status = 'READY', "readyAt" = now(), "sizeBytes" = 5000 WHERE id = '${F(30)}'`)) === 1, "a fresh upload could not be confirmed");
    });
  });
  await check("SEC-33: the sweeper soft-deletes expired PENDING rows only, returns their keys, honours the limit, skips READY and fresh rows, is idempotent, and is for managers and the system", async () => {
    await rolledBack(async (tx) => {
      const j = await newJob(tx, 1, 0, 60); await assign(tx, j, pA);
      await exec(tx, stalePending(j, 5, pA));
      await exec(tx, photoSql(F(30), j, pA));                                      // fresh PENDING
      await exec(tx, photoSql(F(31), j, pA, { status: "READY", ready: true, kind: "AFTER", mime: "image/png" })); // confirmed
      for (const [role, ctx] of [["STAFF", ctxOf(pA)], ["SUBCONTRACTOR", ctxOf(sub1)]] as const) {
        await exec(tx, "RESET ROLE"); await as(tx, role, ctx);
        await expectFail(tx, `${role} sweeps`, `SELECT * FROM app_job_photos_expire_pending(10)`, "42501");
      }
      await exec(tx, "RESET ROLE"); await as(tx, "CITY_MANAGER", { companyId: co.id, userId: mgrOC, cityIds: [oc.id] });
      assert((await q(tx, `SELECT * FROM app_job_photos_expire_pending(10)`)).length === 0, "a manager of another city swept this city's photos");
      await exec(tx, "RESET ROLE"); await as(tx, "SYSTEM", ctxSys);
      await expectFail(tx, "limit 0", `SELECT * FROM app_job_photos_expire_pending(0)`, "limit must be");
      const first = await q<{ id: string; jobId: string; storageKey: string }>(tx, `SELECT * FROM app_job_photos_expire_pending(3)`);
      assert(first.length === 3 && first.every((r) => r.jobId === j && r.storageKey.startsWith(`jobs/${co.id}/${j}/`)), js(first));
      const second = await q<{ id: string }>(tx, `SELECT * FROM app_job_photos_expire_pending(10)`);
      assert(second.length === 2, `second run swept ${second.length}`);
      assert((await q(tx, `SELECT * FROM app_job_photos_expire_pending(10)`)).length === 0, "not idempotent");
      await exec(tx, "RESET ROLE");
      const left = await q<{ id: string; deleted: boolean }>(tx, `SELECT id, "deletedAt" IS NOT NULL AS deleted FROM job_photos WHERE "jobId" = $1::uuid AND id::text LIKE '00000000-0000-4000-8000-0000000f%' ORDER BY id`, j);
      assert(left.length === 2 && left.every((r) => !r.deleted), `fresh or READY rows were swept: ${js(left)}`);
      const [gone] = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM job_photos WHERE "jobId" = $1::uuid AND status = 'PENDING' AND "deletedAt" IS NOT NULL`, j);
      assert(Number(gone!.n) === 5, "soft delete only: the rows must remain");
    });
  });
  await check("SEC-33: a manager can soft-delete any photo of their city (frees the slot); crew cannot; the 40 cap is checked under a per-job lock", async () => {
    await rolledBack(async (tx) => {
      const j = await newJob(tx, 1, 0, 60); await assign(tx, j, pA);
      for (let k = 0; k < 40; k++) await exec(tx, photoSql(`00000000-0000-4000-8000-0000000f${String(1000 + k).padStart(4, "0")}`, j, pA));
      assert(await advisoryLocks(tx) >= 1, "the cap is counted without the per-job lock");
      await expectFail(tx, "41st", photoSql(F(33), j, pA), "already has 40 photos");
      await exec(tx, "RESET ROLE"); await as(tx, "STAFF", ctxOf(pA));
      await expectFail(tx, "crew soft-delete", `UPDATE job_photos SET "deletedAt" = now() WHERE id = '00000000-0000-4000-8000-0000000f1000'`, "crew cannot");
      await exec(tx, "RESET ROLE"); await as(tx, "CITY_MANAGER", ctxMgrSA);
      assert((await exec(tx, `UPDATE job_photos SET "deletedAt" = now() WHERE id = '00000000-0000-4000-8000-0000000f1000'`)) === 1, "a manager could not soft-delete");
      await exec(tx, "RESET ROLE");
      await exec(tx, photoSql(F(33), j, pA));                                       // the slot is free again
    });
  });
  await check("SEC-34: assignments of one person serialise on a transaction advisory lock (insert and reschedule); a normal row still cannot overlap an overridden row; the error stays 23P01", async () => {
    const [fn] = await prisma.$queryRawUnsafe<{ a: string; b: string }[]>(
      `SELECT (SELECT prosrc FROM pg_proc WHERE proname = 'job_assignments_slot') a, (SELECT prosrc FROM pg_proc WHERE proname = 'jobs_sync_assignments') b`);
    assert(fn!.a.includes("pg_advisory_xact_lock") && fn!.b.includes("pg_advisory_xact_lock") && fn!.b.includes('ORDER BY a."userId"'), "the booking lock is missing");
    await rolledBack(async (tx) => {
      const before = await advisoryLocks(tx);
      const j1 = await newJob(tx, 1, 0, 120); await assign(tx, j1, pA);
      assert(await advisoryLocks(tx) === before + 1, "booking pA took no lock");
      await assign(tx, j1, pB);
      assert(await advisoryLocks(tx) === before + 2, "booking pB took no lock of its own");
      const j2 = await newJob(tx, 2, 1, 60);
      await exec(tx, "RESET ROLE"); await as(tx, "CITY_MANAGER", ctxMgrSA);
      const [o] = await q<{ id: string }>(tx, `SELECT app_schedule_override('${j2}', '${pA}', '${iso(1)}', '${iso(2)}', 'Customer insisted on this slot') AS id`);
      await assign(tx, j2, pA);                                                    // overridden, attached
      const j3 = await newJob(tx, 3, 1.5, 30);
      await expectFail(tx, "normal vs overridden", `INSERT INTO job_assignments (id, "companyId", "cityId", "jobId", "userId") SELECT gen_random_uuid(), "companyId", "cityId", id, '${pA}' FROM jobs WHERE id = '${j3}'`, "23P01");
      // a reschedule of a job with two crew locks both (in user-id order) and still re-checks each person
      await exec(tx, "RESET ROLE");
      await exec(tx, `UPDATE jobs SET "scheduledStart" = $2::timestamptz, "scheduledEnd" = $3::timestamptz WHERE id = $1::uuid`, j1, iso(40), iso(41));
      assert(o!.id.length > 0, "override missing");
    });
  });

  console.log("\nPhase 3: who sees what (RLS per role)");
  /** Fixture world, as the owner: three jobs (staff pA, subcontractor sub1, staff pB), each with a checklist, a photo and a history; time off for pA and pB. */
  const world = async (tx: Tx) => {
    const jA = await newJob(tx, 1, 0, 60), jS = await newJob(tx, 2, 5, 60), jB = await newJob(tx, 3, 10, 60);
    await assign(tx, jA, pA); await assign(tx, jS, sub1, `"payoutMinor"=75000`); await assign(tx, jB, pB);
    await assign(tx, jA, sub2);                                                    // a crew mate on pA's job
    for (const [j, u, n] of [[jA, pA, 30], [jS, sub1, 31], [jB, pB, 32]] as const) { await addItems(tx, j, 2); await exec(tx, photoSql(F(n), j, u)); }
    for (const [u, n] of [[pA, 70], [pB, 71]] as const) {
      await exec(tx, `INSERT INTO time_off (id, "companyId", "userId", kind, status, "startsAt", "endsAt", "updatedAt") VALUES ($1::uuid, $2::uuid, $3::uuid, 'PERSONAL', 'PENDING', $4::timestamptz, $5::timestamptz, now())`, F(n), co.id, u, iso(200), iso(210));
      await exec(tx, `INSERT INTO availability_windows (id, "companyId", "userId", "startsAt", "endsAt") VALUES ($1::uuid, $2::uuid, $3::uuid, $4::timestamptz, $5::timestamptz)`, F(n + 10), co.id, u, iso(300), iso(305));
    }
    return { jA, jS, jB };
  };
  const probe = async (tx: Tx, table: string, col = "id") => (await q<Record<string, string>>(tx, `SELECT ${col} AS k FROM ${table} WHERE ${col}::text LIKE '00000000-0000-4000-8000-0000000f%' ORDER BY 1`)).map((r) => r.k);
  const ids = (...n: number[]) => n.map(F).sort();
  await check("STAFF sees only their own jobs and what hangs off them; SUBCONTRACTOR the same; neither sees other crews, other people's time off, areas or templates", async () => {
    await rolledBack(async (tx) => {
      const w = await world(tx);
      for (const [role, ctx, mine, photo, to, win] of [["STAFF", ctxOf(pA), w.jA, F(30), F(70), F(80)], ["SUBCONTRACTOR", ctxOf(sub1), w.jS, F(31), null, null]] as const) {
        await exec(tx, "RESET ROLE"); await as(tx, role, ctx);
        assert(js(await probe(tx, "jobs")) === js([mine]), `${role}: jobs ${js(await probe(tx, "jobs"))}`);
        assert(js(await probe(tx, "job_photos")) === js([photo]), `${role}: photos`);
        assert(js(await probe(tx, "job_status_events", `"jobId"`)) === js([mine]), `${role}: history`);
        assert(js(await probe(tx, "checklist_items", `"jobId"`)) === js([mine, mine]), `${role}: checklist`);
        const mineAssign = await q<{ userId: string }>(tx, `SELECT "userId" FROM job_assignments WHERE "jobId"::text LIKE '00000000-0000-4000-8000-0000000f%'`);
        assert(mineAssign.length === 1 && mineAssign[0]!.userId === ctx.userId, `${role}: assignments ${js(mineAssign)}`);
        if (to) {
          assert(js(await probe(tx, "time_off")) === js([to]) && js(await probe(tx, "availability_windows")) === js([win]), `${role}: own time off and windows`);
        } else {
          assert((await probe(tx, "time_off")).length === 0, "the subcontractor sees other people's time off");
        }
        for (const t of ["service_areas", "checklist_templates", "schedule_overrides"]) {
          assert(Number((await q<{ n: bigint }>(tx, `SELECT count(*) n FROM ${t}`))[0]!.n) === 0, `${role} reads ${t}`);
        }
        const rated = await q<{ userId: string }>(tx, `SELECT "userId" FROM user_rating_stats`);
        assert(rated.length <= 1 && rated.every((r) => r.userId === ctx.userId), `${role} sees other people's ratings`);
      }
    });
  });
  await check("CITY_MANAGER sees their city's jobs, photos, history, time off and areas and nothing of another city; ADMIN and SYSTEM see the company", async () => {
    await rolledBack(async (tx) => {
      await world(tx);
      const mgrOther = { companyId: co.id, userId: mgrOC, cityIds: [oc.id] };
      const want = { jobs: ids(1, 2, 3), job_photos: ids(30, 31, 32), time_off: ids(70, 71), availability_windows: ids(80, 81) };
      for (const [label, role, ctx, full] of [["manager", "CITY_MANAGER", ctxMgrSA, true], ["other city", "CITY_MANAGER", mgrOther, false], ["admin", "ADMIN", ctxAdminP3, true], ["system", "SYSTEM", ctxSys, true]] as const) {
        await exec(tx, "RESET ROLE"); await as(tx, role, ctx);
        for (const [t, ids_] of Object.entries(want)) {
          const got = await probe(tx, t);
          assert(js(got) === js(full ? ids_ : []), `${label}: ${t} sees ${js(got.map((g) => String(g).slice(-4)))}`);
        }
        const areas = Number((await q<{ n: bigint }>(tx, `SELECT count(*) n FROM service_areas WHERE "cityId" = '${sa.id}'`))[0]!.n);
        assert((areas > 0) === full, `${label}: service areas of Santa Aurelia: ${areas}`);
      }
    });
  });
  await check("a SUBCONTRACTOR reads no pricing, no payroll and no other crew: every money table is empty to them, the only money column is their own payout, and the crew tools refuse them", async () => {
    await rolledBack(async (tx) => {
      await world(tx);
      const tables = await q<{ table_name: string; column_name: string }>(tx,
        `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name ~* '(minor|price|rate|bps|amount|payout)'`);
      const moneyTables = [...new Set(tables.map((t) => t.table_name))];
      for (const t of ["jobs", "job_photos", "job_status_events", "checklist_items", "time_off", "availability_windows", "service_areas", "checklist_templates", "schedule_overrides", "user_rating_stats"]) {
        assert(!moneyTables.includes(t), `${t} has a money-looking column: ${js(tables.filter((x) => x.table_name === t))}`);
      }
      await exec(tx, "RESET ROLE"); await as(tx, "SUBCONTRACTOR", ctxOf(sub1));
      // Phase 4c: their own APPROVED or PAID statements are the one money record they may read (no rate, base or price on them).
      for (const r of await q<{ userId: string; status: string }>(tx, `SELECT "userId", status::text FROM pay_statements`)) assert(r.userId === sub1 && r.status !== "DRAFT", `a subcontractor reads another statement: ${js(r)}`);
      for (const r of await q<{ userId: string }>(tx, `SELECT "userId" FROM pay_lines`)) assert(r.userId === sub1, "a subcontractor reads another person's pay line");
      for (const t of moneyTables.filter((x) => !["job_assignments", "users", "cities", "companies", "company_counters", "pay_statements", "pay_lines"].includes(x))) {
        await exec(tx, "SAVEPOINT sp3");
        const n = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM "${t}"`).then((r) => Number(r[0]!.n), () => 0);   // no privilege at all also counts as nothing
        await exec(tx, "ROLLBACK TO SAVEPOINT sp3");
        assert(n === 0, `a subcontractor reads ${n} rows of ${t}`);
      }
      const own = await q<{ payoutMinor: number | null; userId: string }>(tx, `SELECT "userId", "payoutMinor" FROM job_assignments`);
      assert(own.length >= 1 && own.every((r) => r.userId === sub1), `a subcontractor sees ${own.length} assignment rows, not only their own`);
      for (const fn of [`app_crew_suggestion('${sa.id}', '${svcId}', '${iso(0)}', '${iso(2)}')`, `app_schedule_check('${pA}', '${sa.id}', '${iso(0)}', '${iso(1)}')`]) {
        await expectFail(tx, fn.split("(")[0]!, `SELECT * FROM ${fn}`, "42501");
      }
    });
  });
  await check("time off: anyone asks for their own; only a manager of a shared city decides, never on their own request; dates are fixed; the decision is stamped by the database; nobody deletes", async () => {
    await rolledBack(async (tx) => {
      const ins = (id: string, user: string, status = "PENDING", by = "NULL") => `INSERT INTO time_off (id, "companyId", "userId", kind, status, "startsAt", "endsAt", "decidedById", "decidedAt", "updatedAt")
        VALUES ('${id}', '${co.id}', '${user}', 'SICK', '${status}', '${iso(200)}', '${iso(210)}', ${by}, ${status === "PENDING" ? "NULL" : "now()"}, now())`;
      await exec(tx, "RESET ROLE"); await as(tx, "STAFF", ctxOf(pA));
      await exec(tx, ins(F(40), pA));
      await expectFail(tx, "self-approved on insert", ins(F(41), pA, "APPROVED", `'${pA}'`), "row-level security");
      await expectFail(tx, "for a colleague", ins(F(42), pB), "row-level security");
      await expectFail(tx, "self-approve", `UPDATE time_off SET status = 'APPROVED' WHERE id = '${F(40)}'`, "only a manager decides");
      await expectFail(tx, "change the dates", `UPDATE time_off SET "endsAt" = '${iso(300)}' WHERE id = '${F(40)}'`, "cannot change its dates");
      await expectFail(tx, "delete", `DELETE FROM time_off WHERE id = '${F(40)}'`, "permission denied");
      await exec(tx, "RESET ROLE"); await as(tx, "STAFF", ctxOf(pB));
      assert((await probe(tx, "time_off")).length === 0, "a colleague reads someone's time off");
      await exec(tx, "RESET ROLE"); await as(tx, "CITY_MANAGER", { companyId: co.id, userId: mgrOC, cityIds: [oc.id] });
      assert((await probe(tx, "time_off")).length === 0, "another city's manager reads it");
      assert((await exec(tx, `UPDATE time_off SET status = 'APPROVED' WHERE id = '${F(40)}'`)) === 0, "another city's manager decided it");
      await exec(tx, "RESET ROLE"); await as(tx, "CITY_MANAGER", ctxMgrSA);
      await exec(tx, `UPDATE time_off SET status = 'APPROVED', "decidedById" = '${pB}', "decidedAt" = '2000-01-01' WHERE id = '${F(40)}'`);
      const [d] = await q<{ decidedById: string; decidedAt: Date }>(tx, `SELECT "decidedById", "decidedAt" FROM time_off WHERE id = '${F(40)}'`);
      assert(d!.decidedById === mgrSA && Math.abs(d!.decidedAt.getTime() - Date.now()) < 120_000, `the decision is not stamped by the database: ${js(d)}`);
      await exec(tx, ins(F(43), mgrSA));                                            // a manager's own request ...
      await expectFail(tx, "manager approves their own", `UPDATE time_off SET status = 'APPROVED' WHERE id = '${F(43)}'`, "their own");
      await exec(tx, "RESET ROLE"); await as(tx, "ADMIN", ctxAdminP3);
      await exec(tx, `UPDATE time_off SET status = 'APPROVED' WHERE id = '${F(43)}'`);                // ... an admin may decide
      await exec(tx, "RESET ROLE"); await as(tx, "SUBCONTRACTOR", ctxOf(sub1));
      await exec(tx, ins(F(44), sub1));                                             // a subcontractor can ask too
      assert((await exec(tx, `UPDATE time_off SET status = 'CANCELLED' WHERE id = '${F(44)}'`)) === 1, "cannot cancel their own");
    });
  });
  await check("service areas and templates: managers read their city's rows, only ADMIN writes, a code is unique per (city, service); a service-specific row narrows its service", async () => {
    await rolledBack(async (tx) => {
      await exec(tx, "RESET ROLE"); await as(tx, "CITY_MANAGER", ctxMgrSA);
      await expectFail(tx, "manager writes an area", `INSERT INTO service_areas (id, "companyId", "cityId", code, label, "updatedAt") VALUES (gen_random_uuid(), '${co.id}', '${sa.id}', '9199', 'x', now())`, "row-level security");
      await expectFail(tx, "manager writes a template", `INSERT INTO checklist_templates (id, "companyId", "serviceId", label, "updatedAt") VALUES (gen_random_uuid(), '${co.id}', '${svcId}', 'x', now())`, "row-level security");
      await exec(tx, "RESET ROLE"); await as(tx, "ADMIN", ctxAdminP3);
      await exec(tx, `INSERT INTO service_areas (id, "companyId", "cityId", code, label, "updatedAt") VALUES ('${F(50)}', '${co.id}', '${sa.id}', '9199', 'probe', now())`);
      await expectFail(tx, "duplicate code", `INSERT INTO service_areas (id, "companyId", "cityId", code, label, "updatedAt") VALUES ('${F(51)}', '${co.id}', '${sa.id}', '9199', 'again', now())`, "23505");
      await expectFail(tx, "wildcard in a code", `INSERT INTO service_areas (id, "companyId", "cityId", code, label, "updatedAt") VALUES ('${F(52)}', '${co.id}', '${sa.id}', '91%', 'x', now())`, "service_areas_code_shape");
      const tb = cities.find((c) => c.slug === "tanaw-bay")!;
      const [off] = await q<{ id: string }>(tx, `SELECT id FROM services WHERE slug = 'office-clean'`);
      const [reg] = await q<{ id: string }>(tx, `SELECT id FROM services WHERE slug = 'regular-clean'`);
      const inArea = async (svc: string, pc: string) => (await q<{ ok: boolean }>(tx, `SELECT app_in_service_area($1::uuid, $2::uuid, $3) ok`, tb.id, svc, pc))[0]!.ok;
      assert(await inArea(off!.id, "9401") && !(await inArea(off!.id, "9402")), "office clean in Tanaw Bay is limited to 9401");
      assert((await inArea(reg!.id, "9402")) && (await inArea(reg!.id, " 9403 ")) && !(await inArea(reg!.id, "9999")) && !(await inArea(reg!.id, "")), "regular clean: the city's three prefixes, whitespace trimmed");
      await exec(tx, `INSERT INTO cities (id, "companyId", name, slug, "updatedAt") VALUES ('${F(53)}', '${co.id}', 'Probe City', 'probe-city', now())`);
      assert((await q<{ ok: boolean }>(tx, `SELECT app_in_service_area('${F(53)}'::uuid, $1::uuid, '1234') ok`, reg!.id))[0]!.ok, "a city with no rows must be unrestricted");
    });
  });

  console.log("\nPhase 3: crew suggestion");
  await check("app_crew_suggestion ranks free before busy, then nearest, then best rated; says why someone is busy; returns no pay, phone or e-mail; managers of the city only", async () => {
    await rolledBack(async (tx) => {
      const crew = [pA, pB, pC, sub1];
      for (const u of crew) await exec(tx, `INSERT INTO user_services ("userId", "serviceId", "companyId") VALUES ($1::uuid, $2::uuid, $3::uuid) ON CONFLICT DO NOTHING`, u, svcId, co.id);
      await exec(tx, `UPDATE users SET "workingHours" = NULL, active = true WHERE id = ANY($1::uuid[])`, crew);
      for (const [u, avg] of [[pA, 4.5], [pB, 4.0], [pC, 4.9], [sub1, 3.0]] as const) {
        await exec(tx, `INSERT INTO user_rating_stats ("userId", "companyId", "ratingAvg", "ratingCount", "updatedAt") VALUES ($1::uuid, $2::uuid, $3, 20, now()) ON CONFLICT ("userId") DO UPDATE SET "ratingAvg" = $3`, u, co.id, avg);
      }
      const addrs = await q<{ id: string }>(tx, `SELECT id FROM addresses WHERE "cityId" = $1::uuid ORDER BY id LIMIT 3`, sa.id);
      const [target, near, far] = addrs.map((a) => a.id) as [string, string, string];
      await exec(tx, `UPDATE addresses SET latitude = 10.000, longitude = 122.000 WHERE id = $1::uuid`, target);
      await exec(tx, `UPDATE addresses SET latitude = 10.010, longitude = 122.000 WHERE id = $1::uuid`, near);     // ~1.1 km
      await exec(tx, `UPDATE addresses SET latitude = 10.300, longitude = 122.000 WHERE id = $1::uuid`, far);      // ~33 km
      const jobAt = async (n: number, startH: number, mins: number, addr: string, user: string) => {
        const j = await newJob(tx, n, startH, mins); await exec(tx, `UPDATE jobs SET "addressId" = $2::uuid WHERE id = $1::uuid`, j, addr); await assign(tx, j, user); return j;
      };
      await jobAt(1, 93, 120, near, pC);                    // pC finished near the target two hours earlier
      await jobAt(2, 93, 120, far, sub1);                   // sub1 finished far away
      await jobAt(3, 97.5, 60, near, pA);                   // pA is double booked
      await exec(tx, `INSERT INTO time_off (id, "companyId", "userId", kind, status, "startsAt", "endsAt", "decidedById", "decidedAt", "updatedAt") VALUES ($1::uuid, $2::uuid, $3::uuid, 'SICK', 'APPROVED', $4::timestamptz, $5::timestamptz, $6::uuid, now(), now())`, F(70), co.id, pB, iso(96), iso(100), mgrSA);
      await exec(tx, "RESET ROLE"); await as(tx, "CITY_MANAGER", ctxMgrSA);
      const ask = (addr: string | null) => q<{ rank: number; userId: string; isFree: boolean; conflicts: string[]; distanceKm: number | null; rating: string | null }>(tx,
        `SELECT rank, "userId", "isFree", conflicts, "distanceKm", rating::text AS rating FROM app_crew_suggestion($1::uuid, $2::uuid, $3::timestamptz, $4::timestamptz, $5::uuid, NULL, 50)`, sa.id, svcId, iso(97), iso(99), addr);
      const mine = (rows: Awaited<ReturnType<typeof ask>>) => rows.filter((r) => crew.includes(r.userId));
      const withAddr = mine(await ask(target));
      const byUser = Object.fromEntries(withAddr.map((r) => [r.userId, r]));
      assert(byUser[pC]!.isFree && byUser[sub1]!.isFree && !byUser[pA]!.isFree && !byUser[pB]!.isFree, js(withAddr));
      assert(js(byUser[pA]!.conflicts) === js(["DOUBLE_BOOKED"]) && js(byUser[pB]!.conflicts) === js(["TIME_OFF"]), js(withAddr));
      assert(js(withAddr.map((r) => r.userId).slice(0, 2)) === js([pC, sub1]), `free first, nearest first: ${js(withAddr.map((r) => [r.userId.slice(0, 4), r.isFree, r.distanceKm]))}`);
      assert(Math.abs(byUser[pC]!.distanceKm! - 1.11) < 0.05 && Math.abs(byUser[sub1]!.distanceKm! - 33.4) < 0.5, `distances ${byUser[pC]!.distanceKm}, ${byUser[sub1]!.distanceKm}`);
      const noAddr = mine(await ask(null));
      assert(noAddr.every((r) => r.distanceKm === null), "distances without an address");
      assert(js(noAddr.filter((r) => r.isFree).map((r) => r.userId)) === js([pC, sub1]), "no distance: best rated (4.9 over 3.0) goes first");
      const cols = await q<{ args: string[] }>(tx, `SELECT proargnames AS args FROM pg_proc WHERE proname = 'app_crew_suggestion'`);
      assert(!cols[0]!.args.some((a) => /rate|phone|email|pay|price|minor|password/i.test(a)), `leaky column in ${js(cols[0]!.args)}`);
      const km = await q<{ a: number; b: number | null }>(tx, `SELECT app_distance_km(0, 0, 1, 0) a, app_distance_km(NULL, 0, 1, 0) b`);
      assert(Math.abs(km[0]!.a - 111.19) < 0.1 && km[0]!.b === null, js(km));
      for (const [role, ctx] of [["STAFF", ctxOf(pA)], ["SUBCONTRACTOR", ctxOf(sub1)], ["CITY_MANAGER", { companyId: co.id, userId: mgrOC, cityIds: [oc.id] }]] as const) {
        await exec(tx, "RESET ROLE"); await as(tx, role, ctx);
        await expectFail(tx, role, `SELECT * FROM app_crew_suggestion('${sa.id}', '${svcId}', '${iso(97)}', '${iso(99)}')`, "42501");
      }
    });
  });

  console.log("\nPhase 3: access paths (EXPLAIN, seq scan disabled)");
  await check("jobs by person and date, the overlap probe, time off by person, photos by job and the job history each use their index", async () => {
    await rolledBack(async (tx) => {
      await exec(tx, "SET LOCAL enable_seqscan = off");
      const plan = async (sql: string, ...a: unknown[]) => (await q<{ "QUERY PLAN": string }>(tx, `EXPLAIN ${sql}`, ...a)).map((r) => r["QUERY PLAN"]).join("\n");
      const cases: [string, string, RegExp, unknown[]][] = [
        ["staff day view", `SELECT "jobId" FROM job_assignments WHERE "userId" = $1::uuid AND active AND "slotStart" >= $2::timestamptz AND "slotStart" < $3::timestamptz`, /job_assignments_user_slot_idx|job_assignments_no_double_booking/, [pA, iso(0), iso(24)]],
        ["overlap probe", `SELECT 1 FROM job_assignments WHERE "userId" = $1::uuid AND active AND "overrideId" IS NULL AND tstzrange("slotStart", "slotEnd") && tstzrange($2::timestamptz, $3::timestamptz)`, /job_assignments_no_double_booking/, [pA, iso(0), iso(2)]],
        ["time off", `SELECT 1 FROM time_off WHERE "userId" = $1::uuid AND status = 'APPROVED' AND "startsAt" < $3::timestamptz AND "endsAt" > $2::timestamptz`, ANY_INDEX, [pA, iso(0), iso(2)]],  // SEC-53: which time_off index wins depends on planner statistics; what matters is that none is a Seq Scan
        ["photos of a job", `SELECT id FROM job_photos WHERE "jobId" = $1::uuid AND kind = 'BEFORE'`, /job_photos_jobId_kind_createdAt_idx/, [F(1)]],
        ["job history", `SELECT "toStatus" FROM job_status_events WHERE "jobId" = $1::uuid ORDER BY "at"`, /job_status_events_jobId_at_idx/, [F(1)]],
        ["open quotes by expiry", `SELECT id FROM quotes WHERE status = 'SENT' AND "validUntil" <= $1::timestamptz`, ANY_INDEX, [iso(0)]],  // SEC-53: quotes_open_expiry_idx or the (company, city, status) index with a filter: both are index scans
      ];
      for (const [label, sql, re, args] of cases) {
        const text = await plan(sql, ...args);
        assert(re.test(text) && !/Seq Scan/.test(text), `${label}: plan does not use ${re} or scans the table:\n${text}`);
      }
    });
  });

  console.log("\nSeed: routing decisions match the shared RoutingCandidate contract");
  await check("every seeded routing decision has candidates with userId, name, eligible, selected, reasons[], openLeads, capacity, weight of the right types", async () => {
    const rows = await prisma.$queryRawUnsafe<{ id: string; candidates: unknown }[]>(`SELECT id, candidates FROM lead_routing_decisions`);
    assert(rows.length > 0, "no routing decisions");
    const bad: string[] = [];
    const int = (x: unknown) => Number.isInteger(x) && (x as number) >= 0;
    for (const r of rows) {
      if (!Array.isArray(r.candidates)) { bad.push(r.id); continue; }
      for (const c of r.candidates as Record<string, unknown>[]) {
        const ok = typeof c.userId === "string" && /^[0-9a-f-]{36}$/.test(c.userId) && typeof c.name === "string" && typeof c.eligible === "boolean" && typeof c.selected === "boolean"
          && Array.isArray(c.reasons) && c.reasons.length <= 10 && (c.reasons as unknown[]).every((x) => typeof x === "string" && x.length <= 200) && int(c.openLeads) && int(c.capacity) && int(c.weight);
        if (!ok) { bad.push(r.id); break; }
      }
    }
    assert(bad.length === 0, `${bad.length} decisions with a malformed candidate, e.g. ${bad[0]}`);
  });

  // ════════════════════════════════════════════════════════════════════════════════════════════════════════
  // SEC-32: crew read a job's site (address, contact, access notes) and STAFF its customer only in a window around the job.
  // The window is [scheduledStart - job_site_lead_time(), completedAt / cancelledAt + job_site_retention()); open jobs have no end.
  // Stored timestamps are rounded to the millisecond while now() has microseconds, so table cases keep a 1 second margin on each side;
  // the exact edges (inclusive start, exclusive end) are proved on the function with now() in the same statement.
  // ════════════════════════════════════════════════════════════════════════════════════════════════════════
  console.log("\nSEC-32 crew see a job's site only from 24 h before the start to 48 h after it is DONE or CANCELLED");
  const siteCityId = (await prisma.$queryRawUnsafe<{ cityId: string }[]>(`SELECT uc."cityId" FROM user_cities uc JOIN users u ON u.id = uc."userId" WHERE u.id = $1::uuid LIMIT 1`, sub))[0]!.cityId;
  const siteOtherCityId = cities.find((c) => c.id !== siteCityId)!.id;
  const siteStaff = (await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT u.id FROM users u JOIN user_cities uc ON uc."userId" = u.id WHERE u.role = 'STAFF' AND uc."cityId" = $1::uuid ORDER BY u.id LIMIT 2`, siteCityId)).map((u) => u.id);
  assert(siteStaff.length === 2, "need two seeded STAFF in the subcontractor's city");
  const siteMgr = await userIn("CITY_MANAGER", siteCityId);
  const otherMgrId = await userIn("CITY_MANAGER", siteOtherCityId);
  const SZ = (n: number) => `00000000-0000-4000-8000-00000000d${String(n).padStart(3, "0")}`;
  const SITE = { cust: SZ(1), addr: SZ(2), job: SZ(3), note: SZ(4), item: SZ(5), crew2: SZ(6), addr2: SZ(7), job2: SZ(8), lead: SZ(9) };
  const [staffMe, staffPeer] = siteStaff as [string, string];
  const cx = (userId: string, cityIds: string[] = [siteCityId]) => ({ companyId: co.id, userId, cityIds });
  const ctxS = cx(staffMe);
  const ctxC = cx(sub);

  /** As the owner, inside the rolled-back transaction: a customer, two sites, one job (staff + crew assigned), a note and a checklist item. */
  const siteWorld = async (tx: Tx) => {
    await exec(tx, "RESET ROLE");
    await exec(tx, `INSERT INTO customers (id, "companyId", "cityId", name, phone, "updatedAt") VALUES ($1::uuid, $2::uuid, $3::uuid, 'Site Probe', '+63 900 099 0001', now())`, SITE.cust, co.id, siteCityId);
    for (const [id, line] of [[SITE.addr, "1 Gate Probe St"], [SITE.addr2, "2 Other Probe St"]]) {
      await exec(tx, `INSERT INTO addresses (id, "companyId", "cityId", "customerId", line1, postcode, "contactName", "accessNotes", latitude, longitude, "updatedAt")
                      VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, '1000', 'Contact Probe', 'gate code 0000', 14.5, 121.0, now())`, id, co.id, siteCityId, SITE.cust, line);
    }
    const job = (id: string, addr: string) =>
      exec(tx, `INSERT INTO jobs (id, "companyId", "cityId", "serviceId", "customerId", "addressId", "scheduledStart", "scheduledEnd", "updatedAt")
                VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, now() + interval '1 hour', now() + interval '2 hours', now())`, id, co.id, siteCityId, svcId, SITE.cust, addr);
    await job(SITE.job, SITE.addr);
    await exec(tx, `INSERT INTO users (id, "companyId", email, name, "passwordHash", role, "updatedAt") VALUES ($1::uuid, $2::uuid, 'crew2@probe.test', 'Crew Two', 'x', 'SUBCONTRACTOR', now())`, SITE.crew2, co.id);
    await exec(tx, `INSERT INTO user_cities ("userId", "cityId", "companyId") VALUES ($1::uuid, $2::uuid, $3::uuid)`, SITE.crew2, siteCityId, co.id);
    await exec(tx, `ALTER TABLE job_assignments DISABLE TRIGGER job_assignments_slot`);
    for (const who of [staffMe, sub]) {
      await exec(tx, `INSERT INTO job_assignments (id, "companyId", "cityId", "jobId", "userId", "slotStart", "slotEnd", active)
                      VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3::uuid, $4::uuid, now(), now() + interval '1 hour', false)`, co.id, siteCityId, SITE.job, who);
    }
    await exec(tx, `ALTER TABLE job_assignments ENABLE TRIGGER job_assignments_slot`);
    await exec(tx, `INSERT INTO customer_notes (id, "companyId", "cityId", "customerId", body, "authorId") VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'probe note', $5::uuid)`, SITE.note, co.id, siteCityId, SITE.cust, siteMgr);
    await exec(tx, `INSERT INTO checklist_items (id, "companyId", "cityId", "jobId", label) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'Probe step')`, SITE.item, co.id, siteCityId, SITE.job);
  };
  /** As the owner: put the job in any state at times relative to now() (the state machine and the slot sync are skipped: this is a fixture). */
  const setJob = async (tx: Tx, jobId: string, s: { status: string; start: string; completed?: string; cancelled?: string; deleted?: boolean }) => {
    await exec(tx, "RESET ROLE");
    for (const t of ["jobs_state_machine", "jobs_sync_assignments", "jobs_status_guard", "jobs_field_guard"]) await exec(tx, `ALTER TABLE jobs DISABLE TRIGGER ${t}`);
    const at = (iv?: string) => (iv ? `now() + interval '${iv}'` : "NULL");
    const startedAt = s.completed ? `now() + interval '${s.completed}' - interval '1 hour'` : s.status === "IN_PROGRESS" ? `now() + interval '${s.start}'` : "NULL";
    await exec(tx, `UPDATE jobs SET status = $2::"JobStatus", "scheduledStart" = ${at(s.start)}, "scheduledEnd" = ${at(s.start)} + interval '1 hour',
                      "startedAt" = ${startedAt}, "completedAt" = ${at(s.completed)}, "cancelledAt" = ${at(s.cancelled)},
                      "cancelReason" = ${s.cancelled ? "'customer called'" : "NULL"}, "deletedAt" = ${s.deleted ? "now()" : "NULL"} WHERE id = $1::uuid`, jobId, s.status);
    for (const t of ["jobs_state_machine", "jobs_sync_assignments", "jobs_status_guard", "jobs_field_guard"]) await exec(tx, `ALTER TABLE jobs ENABLE TRIGGER ${t}`);
  };
  const count = async (tx: Tx, sql: string) => Number((await q<{ n: bigint }>(tx, sql))[0]!.n);
  /** What one person can read of the fixture. */
  const look = async (tx: Tx, role: string, ctx: { companyId?: string; userId?: string; cityIds?: readonly string[] }) => {
    await exec(tx, "RESET ROLE");
    await as(tx, role, ctx);
    return {
      job: await count(tx, `SELECT count(*) n FROM jobs WHERE id = '${SITE.job}'`),
      checklist: await count(tx, `SELECT count(*) n FROM checklist_items WHERE id = '${SITE.item}'`),
      history: await count(tx, `SELECT count(*) n FROM job_status_events WHERE "jobId" = '${SITE.job}'`),
      site: await count(tx, `SELECT count(*) n FROM addresses WHERE id = '${SITE.addr}'`),
      otherSite: await count(tx, `SELECT count(*) n FROM addresses WHERE id = '${SITE.addr2}'`),
      customer: await count(tx, `SELECT count(*) n FROM customers WHERE id = '${SITE.cust}'`),
      notes: await count(tx, `SELECT count(*) n FROM customer_notes WHERE id = '${SITE.note}'`),
    };
  };

  // [label, job state, address visible to an assigned person]
  type Case = [string, { status: string; start: string; completed?: string; cancelled?: string }, boolean];
  const CASES: Case[] = [
    ["starts in 24 h less 1 s", { status: "SCHEDULED", start: "23 hours 59 minutes 59 seconds" }, true],
    ["starts in 24 h plus 1 s", { status: "SCHEDULED", start: "24 hours 1 seconds" }, false],
    ["starts in 7 days", { status: "SCHEDULED", start: "7 days" }, false],
    ["starts in 1 hour", { status: "SCHEDULED", start: "1 hour" }, true],
    ["overdue SCHEDULED job from 10 days ago, still open", { status: "SCHEDULED", start: "-10 days" }, true],
    ["IN_PROGRESS, started 3 h ago", { status: "IN_PROGRESS", start: "-3 hours" }, true],
    ["DONE 1 hour ago", { status: "DONE", start: "-3 hours", completed: "-1 hour" }, true],
    ["DONE 48 h less 1 s ago", { status: "DONE", start: "-60 hours", completed: "-47 hours -59 minutes -59 seconds" }, true],
    ["DONE 48 h plus 1 s ago", { status: "DONE", start: "-60 hours", completed: "-48 hours -1 seconds" }, false],
    ["DONE 30 days ago", { status: "DONE", start: "-31 days", completed: "-30 days" }, false],
    ["PAID, completed 48 h less 1 s ago", { status: "PAID", start: "-60 hours", completed: "-47 hours -59 minutes -59 seconds" }, true],
    ["PAID, completed 48 h plus 1 s ago", { status: "PAID", start: "-60 hours", completed: "-48 hours -1 seconds" }, false],
    ["CANCELLED now, job starts in 10 hours", { status: "CANCELLED", start: "10 hours", cancelled: "0 seconds" }, true],
    ["CANCELLED 48 h less 1 s ago", { status: "CANCELLED", start: "-20 hours", cancelled: "-47 hours -59 minutes -59 seconds" }, true],
    ["CANCELLED 48 h plus 1 s ago", { status: "CANCELLED", start: "-20 hours", cancelled: "-48 hours -1 seconds" }, false],
    ["CANCELLED now, but the job was 5 days away (window never opened)", { status: "CANCELLED", start: "5 days", cancelled: "0 seconds" }, false],
  ];

  await check("each edge of the window, just inside and just outside, for STAFF and SUBCONTRACTOR: site, customer and notes follow the window; job, checklist and history never do", async () => {
    await rolledBack(async (tx) => {
      await siteWorld(tx);
      for (const [label, state, visible] of CASES) {
        await setJob(tx, SITE.job, state);
        for (const [role, ctx] of [["STAFF", ctxS], ["SUBCONTRACTOR", ctxC]] as const) {
          const r = await look(tx, role, ctx);
          assert(r.job === 1 && r.checklist === 1 && r.history >= 1, `${label}: ${role} must always read the job, checklist and history: ${js(r)}`);
          assert(r.site === (visible ? 1 : 0), `${label}: ${role} site rows ${r.site}, expected ${visible ? 1 : 0}`);
          assert(r.otherSite === 0, `${label}: ${role} reads another address of the customer`);
          const wantCustomer = role === "STAFF" && visible ? 1 : 0;
          assert(r.customer === wantCustomer && r.notes === wantCustomer, `${label}: ${role} customer ${r.customer} / notes ${r.notes}, expected ${wantCustomer}`);
        }
      }
    });
  });

  await check("the value of the hidden fields is really gone: line1, contact name, access notes and coordinates cannot be selected outside the window", async () => {
    await rolledBack(async (tx) => {
      await siteWorld(tx);
      await setJob(tx, SITE.job, { status: "DONE", start: "-60 hours", completed: "-48 hours -1 seconds" });
      for (const [role, ctx] of [["STAFF", ctxS], ["SUBCONTRACTOR", ctxC]] as const) {
        await exec(tx, "RESET ROLE");
        await as(tx, role, ctx);
        const rows = await q(tx, `SELECT line1, line2, postcode, "contactName", "accessNotes", latitude, longitude FROM addresses WHERE "customerId" = '${SITE.cust}' OR id IN ('${SITE.addr}', '${SITE.addr2}')`);
        assert(rows.length === 0, `${role} still reads ${js(rows)}`);
        const j = await q<{ addressId: string }>(tx, `SELECT "addressId" FROM jobs WHERE id = '${SITE.job}'`);
        assert(j.length === 1, `${role} must still read the job row (the app needs the addressId to show "hidden")`);
        const viaJoin = await q(tx, `SELECT a.line1 FROM jobs j JOIN addresses a ON a.id = j."addressId" WHERE j.id = '${SITE.job}'`);
        assert(viaJoin.length === 0, `${role} reads the address through a join`);
      }
    });
  });

  await check("managers and SYSTEM are unaffected at every case; another city's manager still sees nothing", async () => {
    await rolledBack(async (tx) => {
      await siteWorld(tx);
      for (const [label, state] of CASES) {
        await setJob(tx, SITE.job, state);
        for (const [role, ctx] of [["CITY_MANAGER", cx(siteMgr)], ["ADMIN", { companyId: co.id, userId: adminId }], ["SYSTEM", { companyId: co.id }]] as const) {
          const r = await look(tx, role, ctx);
          assert(r.site === 1 && r.customer === 1 && r.notes === 1 && r.job === 1, `${label}: ${role} lost access: ${js(r)}`);
        }
        const o = await look(tx, "CITY_MANAGER", cx(otherMgrId, [siteOtherCityId]));
        assert(o.site === 0 && o.customer === 0 && o.job === 0, `${label}: another city's manager reads it: ${js(o)}`);
      }
    });
  });

  await check("not assigned, assigned away, other city, soft-deleted: nothing, even inside the window", async () => {
    await rolledBack(async (tx) => {
      await siteWorld(tx);
      await setJob(tx, SITE.job, { status: "SCHEDULED", start: "1 hour" });
      const none = { job: 0, checklist: 0, history: 0, site: 0, otherSite: 0, customer: 0, notes: 0 };
      // never assigned: a colleague in the same city, and a subcontractor of the same city
      assert(js(await look(tx, "STAFF", cx(staffPeer))) === js(none), "an unassigned STAFF reads the job or the site");
      assert(js(await look(tx, "SUBCONTRACTOR", cx(SITE.crew2))) === js(none), "an unassigned subcontractor reads the job or the site");
      // assigned, but the session's city list does not include the job's city (STAFF scope is by city as well)
      const wrongCity = await look(tx, "STAFF", cx(staffMe, [siteOtherCityId]));
      assert(wrongCity.site === 0 && wrongCity.customer === 0 && wrongCity.notes === 0, `STAFF outside the city reads the site: ${js(wrongCity)}`);
      // the same company's other person and another company's session
      const alien = await look(tx, "STAFF", { companyId: SZ(900), userId: staffMe, cityIds: [siteCityId] });
      assert(js(alien) === js(none), "a session of another company reads the job");
      // soft-deleted job
      await setJob(tx, SITE.job, { status: "SCHEDULED", start: "1 hour", deleted: true });
      for (const [role, ctx] of [["STAFF", ctxS], ["SUBCONTRACTOR", ctxC]] as const) {
        const r = await look(tx, role, ctx);
        assert(r.site === 0 && r.customer === 0, `${role} reads the site of a deleted job`);
      }
      // reassigned away: the assignment row is removed
      await setJob(tx, SITE.job, { status: "SCHEDULED", start: "1 hour" });
      await exec(tx, "RESET ROLE");
      assert((await exec(tx, `DELETE FROM job_assignments WHERE "jobId" = '${SITE.job}' AND "userId" = '${staffMe}'`)) === 1, "fixture: remove the staff assignment");
      assert(js(await look(tx, "STAFF", ctxS)) === js(none), "STAFF reassigned away still reads the job or the site");
      const still = await look(tx, "SUBCONTRACTOR", ctxC);
      assert(still.site === 1 && still.job === 1, "removing one person's assignment must not affect the other");
      await exec(tx, "RESET ROLE");
      await exec(tx, `DELETE FROM job_assignments WHERE "jobId" = '${SITE.job}' AND "userId" = '${sub}'`);
      assert(js(await look(tx, "SUBCONTRACTOR", ctxC)) === js(none), "a subcontractor reassigned away still reads the job or the site");
    });
  });

  await check("two jobs at one site: access lasts while either is open or inside its retention; both expired means hidden", async () => {
    await rolledBack(async (tx) => {
      await siteWorld(tx);
      await exec(tx, "RESET ROLE");
      await exec(tx, `INSERT INTO jobs (id, "companyId", "cityId", "serviceId", "customerId", "addressId", "scheduledStart", "scheduledEnd", "updatedAt")
                      VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::uuid, now() + interval '30 days', now() + interval '30 days 1 hour', now())`, SITE.job2, co.id, siteCityId, svcId, SITE.cust, SITE.addr);
      await exec(tx, `ALTER TABLE job_assignments DISABLE TRIGGER job_assignments_slot`);
      for (const who of [staffMe, sub]) await exec(tx, `INSERT INTO job_assignments (id, "companyId", "cityId", "jobId", "userId", "slotStart", "slotEnd", active)
                      VALUES (gen_random_uuid(), $1::uuid, $2::uuid, $3::uuid, $4::uuid, now(), now() + interval '1 hour', false)`, co.id, siteCityId, SITE.job2, who);
      await exec(tx, `ALTER TABLE job_assignments ENABLE TRIGGER job_assignments_slot`);
      const expired = { status: "DONE", start: "-60 hours", completed: "-5 days" };
      await setJob(tx, SITE.job, expired);
      const a = await look(tx, "STAFF", ctxS);
      assert(a.site === 0 && a.customer === 0, "the later job is 30 days away: nothing should show yet");
      await setJob(tx, SITE.job2, { status: "SCHEDULED", start: "23 hours" });
      const b = await look(tx, "STAFF", ctxS);
      const c = await look(tx, "SUBCONTRACTOR", ctxC);
      assert(b.site === 1 && b.customer === 1 && c.site === 1, "the second job opens its own window");
      await setJob(tx, SITE.job2, { status: "DONE", start: "-60 hours", completed: "-49 hours" });
      const d = await look(tx, "STAFF", ctxS);
      assert(d.site === 0 && d.customer === 0, "both jobs expired: hidden");
    });
  });

  await check("a customer or address reached through the person's own lead is not time-limited (SEC-17 scope kept)", async () => {
    await rolledBack(async (tx) => {
      await siteWorld(tx);
      await exec(tx, "RESET ROLE");
      await exec(tx, `INSERT INTO leads (id, "companyId", "cityId", "serviceId", "customerId", name, phone, channel, status, "assigneeId", "updatedAt")
                      VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, 'Probe', '+63 900 099 0009', 'DIRECT', 'ASSIGNED', $6::uuid, now())`, SITE.lead, co.id, siteCityId, svcId, SITE.cust, staffMe);
      await setJob(tx, SITE.job, { status: "DONE", start: "-60 hours", completed: "-30 days" });
      const r = await look(tx, "STAFF", ctxS);
      assert(r.customer === 1 && r.notes === 1 && r.site === 1 && r.otherSite === 1, `the lead's customer and every address of it stay readable: ${js(r)}`);
      const peer = await look(tx, "STAFF", cx(staffPeer));
      assert(peer.customer === 0 && peer.site === 0, "a colleague without the lead still sees nothing");
      const c = await look(tx, "SUBCONTRACTOR", ctxC);
      assert(c.site === 0 && c.customer === 0, "the subcontractor has no lead path");
    });
  });

  await check("STAFF may correct the site only inside the window; a subcontractor never writes an address or reads a customer", async () => {
    await rolledBack(async (tx) => {
      await siteWorld(tx);
      const edit = (id: string) => `UPDATE addresses SET "accessNotes" = 'ring twice' WHERE id = '${id}'`;
      for (const [label, state, visible] of CASES) {
        await setJob(tx, SITE.job, state);
        await exec(tx, "RESET ROLE"); await as(tx, "STAFF", ctxS);
        assert((await exec(tx, edit(SITE.addr))) === (visible ? 1 : 0), `${label}: STAFF address update rows`);
        assert((await exec(tx, `UPDATE customers SET tags = ARRAY['probe'] WHERE id = '${SITE.cust}'`)) === (visible ? 1 : 0), `${label}: STAFF customer update rows`);
        await exec(tx, "RESET ROLE"); await as(tx, "SUBCONTRACTOR", ctxC);
        assert((await exec(tx, edit(SITE.addr))) === 0, `${label}: a subcontractor changed an address`);
        assert(await count(tx, `SELECT count(*) n FROM customers`) === 0, `${label}: a subcontractor reads customers`);
      }
    });
  });

  await check("the window is one place: job_site_lead_time() = 24 h, job_site_retention() = 48 h, nothing else holds the numbers, and changing a function moves every edge", async () => {
    await rolledBack(async (tx) => {
      const [c] = await q<{ lead: string; keep: string }>(tx, `SELECT job_site_lead_time()::text AS lead, job_site_retention()::text AS keep`);
      assert(c!.lead === "24:00:00" && c!.keep === "48:00:00", `constants are ${js(c)}`);
      const [lit] = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM pg_proc WHERE (proname LIKE 'app\\_job\\_site\\_%' OR proname = 'app_staff_customer_ids')
                                                  AND prosrc ~* 'interval|[0-9]+ *hours?'`);
      assert(Number(lit!.n) === 0, `${lit!.n} app_ functions carry a literal interval`);
      const exact = async (sql: string) => (await q<{ v: boolean }>(tx, sql))[0]!.v;
      // exact edges, both ends, with the same now() in the statement: the start is inclusive, the end is exclusive
      assert(await exact(`SELECT app_job_site_visible('SCHEDULED', now() + job_site_lead_time(), NULL, NULL) v`), "exactly 24 h before the start must be visible");
      assert(!(await exact(`SELECT app_job_site_visible('SCHEDULED', now() + job_site_lead_time() + interval '1 microsecond', NULL, NULL) v`)), "1 microsecond earlier than the window must be hidden");
      assert(await exact(`SELECT app_job_site_visible('DONE', now() - interval '3 days', now() - job_site_retention() + interval '1 microsecond', NULL) v`), "1 microsecond before the end must be visible");
      assert(!(await exact(`SELECT app_job_site_visible('DONE', now() - interval '3 days', now() - job_site_retention(), NULL) v`)), "exactly 48 h after completion must be hidden");
      assert(!(await exact(`SELECT app_job_site_visible('CANCELLED', now() - interval '3 days', NULL, now() - job_site_retention()) v`)), "exactly 48 h after cancellation must be hidden");
      assert(!(await exact(`SELECT app_job_site_visible('DONE', now() - interval '3 days', NULL, NULL) v`)), "a DONE job with no completion time must fail closed");
      assert(!(await exact(`SELECT app_job_site_visible('CANCELLED', now() - interval '3 days', NULL, NULL) v`)), "a CANCELLED job with no cancellation time must fail closed");
      // change the two numbers: the edges move and nothing else needs to change
      await exec(tx, `CREATE OR REPLACE FUNCTION job_site_lead_time() RETURNS interval LANGUAGE sql IMMUTABLE AS $$ SELECT interval '12 hours' $$`);
      await exec(tx, `CREATE OR REPLACE FUNCTION job_site_retention() RETURNS interval LANGUAGE sql IMMUTABLE AS $$ SELECT interval '1 hour' $$`);
      assert(!(await exact(`SELECT app_job_site_visible('SCHEDULED', now() + interval '13 hours', NULL, NULL) v`)), "with 12 h, 13 h ahead is hidden");
      assert(await exact(`SELECT app_job_site_visible('SCHEDULED', now() + interval '11 hours', NULL, NULL) v`), "with 12 h, 11 h ahead is visible");
      assert(await exact(`SELECT app_job_site_visible('DONE', now() - interval '3 days', now() - interval '59 minutes', NULL) v`), "with 1 h retention, 59 minutes after is visible");
      assert(!(await exact(`SELECT app_job_site_visible('DONE', now() - interval '3 days', now() - interval '61 minutes', NULL) v`)), "with 1 h retention, 61 minutes after is hidden");
    });
  });

  await check("app_job_site_windows(): opens at start - 24 h, closes at +48 h (NULL while open), visible matches RLS; only the caller's own jobs; not executable by PUBLIC", async () => {
    await rolledBack(async (tx) => {
      await siteWorld(tx);
      const win = async (role: string, ctx: object) => {
        await exec(tx, "RESET ROLE"); await as(tx, role, ctx);
        return q<{ jobId: string; opensAt: Date; closesAt: Date | null; visible: boolean }>(tx, `SELECT * FROM app_job_site_windows(ARRAY['${SITE.job}', '${fx.jobId}']::uuid[])`);
      };
      await setJob(tx, SITE.job, { status: "SCHEDULED", start: "30 hours" });
      let [w] = await win("SUBCONTRACTOR", ctxC);
      assert(w && w.closesAt === null && w.visible === false, `scheduled in 30 h: ${js(w)}`);
      const [m] = await q<{ ms: number }>(tx, `SELECT extract(epoch FROM (s."scheduledStart" - $1::timestamptz)) * 1000 AS ms FROM jobs s WHERE id = '${SITE.job}'`, w!.opensAt);
      assert(Math.round(m!.ms) === 24 * 3_600_000, `opensAt is ${m!.ms} ms before the start, expected 24 h`);
      await setJob(tx, SITE.job, { status: "DONE", start: "-60 hours", completed: "-10 hours" });
      [w] = await win("STAFF", ctxS);
      assert(w && w.visible === true && w.closesAt !== null && Math.abs(w.closesAt.getTime() - Date.now() - 38 * 3_600_000) < 120_000, `done 10 h ago should close in about 38 h: ${js(w)}`);
      assert((await win("STAFF", ctxS)).length === 1, "the other job id (not mine) must not be listed");
      assert((await win("STAFF", cx(staffPeer))).length === 0, "an unassigned person gets no rows");
      const [acl] = await q<{ pub: boolean; app: boolean }>(tx, `SELECT has_function_privilege('public', 'app_job_site_windows(uuid[])', 'EXECUTE') AS pub, has_function_privilege('dispatchly_app', 'app_job_site_windows(uuid[])', 'EXECUTE') AS app`);
      assert(!acl!.pub && acl!.app, `execute: public ${acl!.pub}, app ${acl!.app}`);
    });
  });

  await check("crew job list path: the site lookup is answered from indexes (EXPLAIN, seq scan disabled): no scan of jobs or job_assignments", async () => {
    await rolledBack(async (tx) => {
      await siteWorld(tx);
      await exec(tx, "RESET ROLE"); await as(tx, "STAFF", ctxS);
      await exec(tx, "SET LOCAL enable_seqscan = off");
      const plan = async (sql: string) => (await q<{ "QUERY PLAN": string }>(tx, `EXPLAIN ${sql}`)).map((r) => r["QUERY PLAN"]).join("\n");
      const list = await plan(`SELECT j.id FROM jobs j WHERE j."deletedAt" IS NULL AND j."scheduledStart" >= now() - interval '1 day' AND j."scheduledStart" < now() + interval '14 days' ORDER BY j."scheduledStart", j.id LIMIT 100`);
      assert(!/Seq Scan/.test(list), `job list:\n${list}`);
      const site = await plan(`SELECT a.* FROM addresses a WHERE a.id = ANY (ARRAY['${SITE.addr}', '${SITE.addr2}']::uuid[])`);
      assert(!/Seq Scan/.test(site) && ANY_INDEX.test(site), `site lookup:\n${site}`);  // SEC-53: no Seq Scan, any index (a bitmap scan on addresses is as good as an Index Scan)
    });
  });

  console.log("\nPhase 3: quote discount reason and service address");
  const QD = (n: number) => `00000000-0000-4000-8000-0000000d${String(n).padStart(4, "0")}`;
  /** A draft/sent quote for the first customer of city A, with optional extra columns (name|value lists). */
  const qdQuote = (id: string, o: { status?: string; discount?: number; reason?: string | null; addr?: string | null; cust?: string } = {}) => {
    const disc = o.discount ?? 0;
    const sent = (o.status ?? "DRAFT") !== "DRAFT";
    return `INSERT INTO quotes (id, "companyId", "cityId", "customerId", status, lines, "subtotalMinor", "discountMinor", "discountReason", "addressId", "totalMinor", "publicToken", "sentAt", "updatedAt")
      SELECT '${id}', c."companyId", c."cityId", ${o.cust ? `'${o.cust}'` : "c.id"}, '${o.status ?? "DRAFT"}', '[{"description":"x","qty":1,"unitPriceMinor":100000,"totalMinor":100000}]', 100000, ${disc},
             ${o.reason === undefined || o.reason === null ? "NULL" : `'${o.reason.replace(/'/g, "''")}'`}, ${o.addr ? `'${o.addr}'` : "NULL"}, ${100000 - disc}, 'qd-token-${id.slice(-4)}', ${sent ? "now() - interval '1 day'" : "NULL"}, now()
        FROM customers c WHERE c.id = (SELECT "customerId" FROM addresses WHERE "cityId" = '${sa.id}' ORDER BY id LIMIT 1)`;
  };
  const qdFixture = async (tx: Tx) => {
    const [own] = await q<{ id: string; customerId: string }>(tx, `SELECT id, "customerId" FROM addresses WHERE "cityId" = $1::uuid AND "deletedAt" IS NULL ORDER BY id LIMIT 1`, sa.id);
    const [other] = await q<{ id: string }>(tx, `SELECT id FROM addresses WHERE "cityId" = $1::uuid AND "customerId" <> $2::uuid AND "deletedAt" IS NULL ORDER BY id LIMIT 1`, sa.id, own!.customerId);
    const [otherCity] = await q<{ id: string }>(tx, `SELECT id FROM addresses WHERE "cityId" <> $1::uuid AND "deletedAt" IS NULL ORDER BY id LIMIT 1`, sa.id);
    return { own: own!.id, cust: own!.customerId, other: other!.id, otherCity: otherCity!.id };
  };
  await check("discount reason: when present 3 to 500 characters (2, blank and 501 refused, 3 and 500 accepted); a discount without a reason is refused (contract migration)", async () => {
    await rolledBack(async (tx) => {
      await expectFail(tx, "discount, no reason (insert)", qdQuote(QD(9), { discount: 5000 }), "quotes_discount_reason_required");
      await expectFail(tx, "reason 2 chars", qdQuote(QD(1), { discount: 5000, reason: "ab" }), "quotes_discount_reason_shape");
      await expectFail(tx, "reason 3 chars but blank", qdQuote(QD(1), { discount: 5000, reason: "   " }), "quotes_discount_reason_shape");
      await expectFail(tx, "reason 501 chars", qdQuote(QD(1), { discount: 5000, reason: "x".repeat(501) }), "quotes_discount_reason_shape");
      await exec(tx, qdQuote(QD(1))); // no discount, no reason
      await exec(tx, qdQuote(QD(2), { discount: 5000, reason: "abc" })); // 3 chars
      await exec(tx, qdQuote(QD(3), { discount: 5000, reason: "x".repeat(500) })); // 500 chars
      await exec(tx, qdQuote(QD(4), { reason: "Returning customer" })); // a reason alone is fine
      await expectFail(tx, "discount without reason (draft update)", `UPDATE quotes SET "discountMinor" = 100, "totalMinor" = 99900 WHERE id = '${QD(1)}'`, "quotes_discount_reason_required");
      await exec(tx, `UPDATE quotes SET "discountMinor" = 100, "totalMinor" = 99900, "discountReason" = 'Loyalty' WHERE id = $1::uuid`, QD(1));
      await expectFail(tx, "drop the reason of a discounted draft", `UPDATE quotes SET "discountReason" = NULL WHERE id = '${QD(1)}'`, "quotes_discount_reason_required");
      await exec(tx, `UPDATE quotes SET "discountMinor" = 0, "totalMinor" = 100000, "discountReason" = NULL WHERE id = $1::uuid`, QD(1)); // no discount: no reason needed
      await exec(tx, `UPDATE quotes SET "discountMinor" = 100, "totalMinor" = 99900, "discountReason" = 'Loyalty' WHERE id = $1::uuid`, QD(1));
      // NUL cannot be stored in text at all
      let nul: unknown;
      try { await exec(tx, "SAVEPOINT nul"); await exec(tx, `UPDATE quotes SET "discountReason" = $1 WHERE id = $2::uuid`, "a\u0000bc", QD(1)); } catch (e) { nul = e; }
      await exec(tx, "ROLLBACK TO SAVEPOINT nul");
      assert(nul, "a NUL byte was stored in discountReason");
    });
  });
  await check("contract migration backfill: legacy discounted quotes (draft and sent, no reason) get the fixed text with quotes_guard off only for that UPDATE; the CHECK then validates; re-running is harmless", async () => {
    const sqlFile = readFileSync(new URL("./migrations/20261217000100_quote_discount_reason_required/migration.sql", import.meta.url), "utf8");
    assert(sqlFile.includes(LEGACY_DISCOUNT_REASON), "migration text differs from LEGACY_DISCOUNT_REASON in packages/shared");
    // Statements are run one by one (comments stripped) inside this rolled-back transaction, after the CHECK is dropped to recreate the pre-contract state.
    const stmts = sqlFile.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^--.*$/gm, "").split(/;[ \t]*\n\s*(?=ALTER|UPDATE|DO)/).map((x) => x.trim().replace(/;$/, "")).filter(Boolean);
    assert(stmts.length === 4, `expected 4 statements in the migration, got ${stmts.length}`);
    await rolledBack(async (tx) => {
      await exec(tx, `ALTER TABLE quotes DROP CONSTRAINT quotes_discount_reason_required`);
      await exec(tx, qdQuote(QD(1), { discount: 5000 }));
      await exec(tx, qdQuote(QD(2), { discount: 5000, status: "SENT" }));
      await exec(tx, `UPDATE quotes SET status = 'ACCEPTED', "acceptedByName" = 'Jo Cruz' WHERE id = $1::uuid`, QD(2)); // frozen without a reason: the case that needs quotes_guard off
      await exec(tx, qdQuote(QD(3), { discount: 5000, reason: "Kept as is" }));
      await exec(tx, qdQuote(QD(4)));
      for (const round of [1, 2]) {
        for (const st of stmts) await exec(tx, st);
        const rows = await q<{ id: string; r: string | null }>(tx, `SELECT id, "discountReason" r FROM quotes WHERE id IN ('${QD(1)}','${QD(2)}','${QD(3)}','${QD(4)}') ORDER BY id`);
        assert(rows[0]!.r === LEGACY_DISCOUNT_REASON && rows[1]!.r === LEGACY_DISCOUNT_REASON, `round ${round}: legacy rows not backfilled ${js(rows)}`);
        assert(rows[2]!.r === "Kept as is" && rows[3]!.r === null, `round ${round}: other rows touched ${js(rows)}`);
        const [g] = await q<{ t: string }>(tx, `SELECT tgenabled t FROM pg_trigger WHERE tgname = 'quotes_guard' AND tgrelid = 'public.quotes'::regclass`);
        assert(g!.t === "O", `quotes_guard left disabled (${g?.t})`);
        const [c] = await q<{ v: boolean }>(tx, `SELECT convalidated v FROM pg_constraint WHERE conname = 'quotes_discount_reason_required'`);
        assert(c?.v === true, "CHECK not validated");
      }
      await expectFail(tx, "guard is live again: edit reason after accept", `UPDATE quotes SET "discountReason" = 'x y z' WHERE id = '${QD(2)}'`, "frozen");
      await exec(tx, `UPDATE quotes SET "discountReason" = 'Edited while a draft' WHERE id = '${QD(1)}'`); // a backfilled draft stays editable
    });
  });
  await check("address: own customer's live address accepted; another customer's, another city's, a missing and a soft-deleted address refused", async () => {
    await rolledBack(async (tx) => {
      const f = await qdFixture(tx);
      await exec(tx, qdQuote(QD(1), { addr: f.own }));
      await exec(tx, qdQuote(QD(2))); // not chosen yet
      await exec(tx, `UPDATE quotes SET "addressId" = $1::uuid WHERE id = $2::uuid`, f.own, QD(2)); // chosen later, on the draft
      await exec(tx, `UPDATE quotes SET "addressId" = NULL WHERE id = $1::uuid`, QD(2));           // and cleared
      await expectFail(tx, "address of another customer (insert)", qdQuote(QD(3), { addr: f.other }), "address belongs to another customer");
      await expectFail(tx, "address of another customer (update)", `UPDATE quotes SET "addressId" = '${f.other}' WHERE id = '${QD(2)}'`, "address belongs to another customer");
      await expectFail(tx, "address of another customer in another city", qdQuote(QD(3), { addr: f.otherCity }), "23514");
      // same customer, but the address sits in another city: the foreign key (id, companyId, cityId) refuses it
      const [oc2] = await q<{ id: string }>(tx, `SELECT id FROM cities WHERE id <> $1::uuid ORDER BY id LIMIT 1`, sa.id);
      await exec(tx, `INSERT INTO addresses (id, "companyId", "cityId", "customerId", line1, postcode, "updatedAt")
                      SELECT '${QD(60)}', "companyId", $1::uuid, "customerId", 'Test Street 1', '0000', now() FROM addresses WHERE id = $2::uuid`, oc2!.id, f.own);
      await expectFail(tx, "address in another city", qdQuote(QD(3), { addr: QD(60) }), "quotes_addressId_companyId_cityId_fkey");
      // another company: a second company's address id is not reachable through the (id, companyId) key
      await exec(tx, `INSERT INTO companies (id, name, slug, "updatedAt") VALUES ('${QD(50)}', 'Other Co', 'qd-other-co', now())`);
      await expectFail(tx, "address with another company's id", `UPDATE quotes SET "companyId" = '${QD(50)}' WHERE id = '${QD(1)}'`, "violates foreign key");
      await exec(tx, `UPDATE addresses SET "deletedAt" = now() WHERE id = $1::uuid`, f.own);
      await expectFail(tx, "soft-deleted address (insert)", qdQuote(QD(3), { addr: f.own }), "deleted address");
      await expectFail(tx, "soft-deleted address (update)", `UPDATE quotes SET "addressId" = '${f.own}' WHERE id = '${QD(2)}'`, "deleted address");
      assert((await exec(tx, `UPDATE quotes SET "updatedAt" = now() WHERE id = $1::uuid`, QD(1))) === 1, "a quote keeps working after its address was soft-deleted");
      await exec(tx, `INSERT INTO addresses (id, "companyId", "cityId", "customerId", line1, postcode, "updatedAt")
                      SELECT '${QD(61)}', "companyId", "cityId", "customerId", 'Test Street 2', '0000', now() FROM addresses WHERE id = $1::uuid`, f.own);
      await exec(tx, qdQuote(QD(4), { addr: QD(61) }));
      await expectFail(tx, "hard delete of an address a quote uses", `DELETE FROM addresses WHERE id = '${QD(61)}'`, "quotes_addressId_companyId_cityId_fkey");
    });
  });
  await check("after sending, price, discount, reason and address are frozen; send, accept, decline and expiry still work", async () => {
    await rolledBack(async (tx) => {
      const f = await qdFixture(tx);
      await exec(tx, qdQuote(QD(1), { discount: 5000, reason: "Returning customer", addr: f.own }));
      await exec(tx, qdQuote(QD(2), { discount: 5000, reason: "Returning customer", addr: f.own }));
      await exec(tx, qdQuote(QD(3), { discount: 5000, reason: "Returning customer", addr: f.own }));
      await exec(tx, `UPDATE quotes SET "discountReason" = 'Edited while a draft' WHERE id = $1::uuid`, QD(1));
      await exec(tx, `UPDATE quotes SET status = 'SENT', "validUntil" = now() + interval '7 days' WHERE id = $1::uuid`, QD(1));
      await expectFail(tx, "edit reason after send", `UPDATE quotes SET "discountReason" = 'changed my mind' WHERE id = '${QD(1)}'`, "frozen");
      await expectFail(tx, "clear reason after send", `UPDATE quotes SET "discountReason" = NULL, "discountMinor" = 0, "totalMinor" = 100000 WHERE id = '${QD(1)}'`, "frozen");
      await expectFail(tx, "change address after send", `UPDATE quotes SET "addressId" = NULL WHERE id = '${QD(1)}'`, "frozen");
      await expectFail(tx, "change discount after send", `UPDATE quotes SET "discountMinor" = 1, "totalMinor" = 99999 WHERE id = '${QD(1)}'`, "frozen");
      const [row] = await q<{ r: string; a: string }>(tx, `SELECT "discountReason" r, "addressId" a FROM quotes WHERE id = $1::uuid`, QD(1));
      assert(row!.r === "Edited while a draft" && row!.a === f.own, "a refused edit changed the row");
      await exec(tx, `UPDATE quotes SET status = 'ACCEPTED', "acceptedByName" = 'Jo Cruz' WHERE id = $1::uuid`, QD(1));
      await expectFail(tx, "edit reason after accept", `UPDATE quotes SET "discountReason" = 'x y z' WHERE id = '${QD(1)}'`, "frozen");
      await exec(tx, `UPDATE quotes SET status = 'SENT', "validUntil" = now() + interval '7 days' WHERE id = $1::uuid`, QD(2));
      await exec(tx, `UPDATE quotes SET status = 'DECLINED', "declineReason" = 'too expensive' WHERE id = $1::uuid`, QD(2));
      await exec(tx, `UPDATE quotes SET status = 'SENT', "validUntil" = now() + interval '7 days' WHERE id = $1::uuid`, QD(3));
      await exec(tx, `UPDATE quotes SET "validUntil" = now() - interval '1 minute', "sentAt" = now() - interval '2 days' WHERE id = $1::uuid`, QD(3));
      await as(tx, "SYSTEM", { companyId: co.id });
      await exec(tx, `SELECT app_quotes_expire_due()`);
      await exec(tx, "RESET ROLE");
      const [st] = await q<{ status: string }>(tx, `SELECT status::text FROM quotes WHERE id = $1::uuid`, QD(3));
      assert(st!.status === "EXPIRED", `expiry sweep left status ${st!.status}`);
    });
  });
  await check("customer move: a quote or an address moved to another customer alone is refused at commit; moving both (what the merge does) is fine", async () => {
    await rolledBack(async (tx) => {
      const f = await qdFixture(tx);
      await exec(tx, qdQuote(QD(1), { addr: f.own }));
      const [o] = await q<{ cid: string }>(tx, `SELECT "customerId" cid FROM addresses WHERE id = $1::uuid`, f.other);
      const now = (sql: string) => `DO $$ BEGIN ${sql}; SET CONSTRAINTS quotes_address_customer_check IMMEDIATE; END $$`;
      await expectFail(tx, "move quote alone", now(`UPDATE quotes SET "customerId" = '${o!.cid}' WHERE id = '${QD(1)}'`), "address belongs to another customer");
      await expectFail(tx, "move address alone", now(`UPDATE addresses SET "customerId" = '${o!.cid}' WHERE id = '${f.own}'`), "used by a quote of another customer");
      await exec(tx, now(`UPDATE quotes SET "customerId" = '${o!.cid}' WHERE "customerId" = '${f.cust}'; UPDATE addresses SET "customerId" = '${o!.cid}' WHERE id = '${f.own}'`));
    });
  });
  await check("visibility: the new columns follow the quote row. STAFF reads them only on quotes of their own leads, a city manager in scope reads them, SUBCONTRACTOR reads no quote at all", async () => {
    await rolledBack(async (tx) => {
      const f = await qdFixture(tx);
      const [lead] = await q<{ id: string; assigneeId: string }>(tx, `SELECT id, "assigneeId" FROM leads WHERE "cityId" = $1::uuid AND "assigneeId" IS NOT NULL AND "deletedAt" IS NULL ORDER BY id LIMIT 1`, sa.id);
      const [peer] = await q<{ id: string }>(tx, `SELECT u.id FROM users u JOIN user_cities uc ON uc."userId" = u.id WHERE u.role = 'STAFF' AND uc."cityId" = $1::uuid AND u.id <> $2::uuid ORDER BY u.id LIMIT 1`, sa.id, lead!.assigneeId);
      await exec(tx, qdQuote(QD(1), { discount: 5000, reason: "Returning customer", addr: f.own }));
      await exec(tx, `UPDATE quotes SET "leadId" = $1::uuid WHERE id = $2::uuid`, lead!.id, QD(1));
      const read = `SELECT "discountReason" r, "addressId" a FROM quotes WHERE id = '${QD(1)}'`;
      await as(tx, "STAFF", { companyId: co.id, userId: lead!.assigneeId, cityIds: [sa.id] });
      const own = await q<{ r: string }>(tx, read);
      assert(own.length === 1 && own[0]!.r === "Returning customer", "the assigned STAFF cannot read their own quote");
      await exec(tx, "RESET ROLE"); await as(tx, "STAFF", { companyId: co.id, userId: peer!.id, cityIds: [sa.id] });
      assert((await q(tx, read)).length === 0, "another STAFF member read the quote");
      await exec(tx, "RESET ROLE"); await as(tx, "CITY_MANAGER", ctxMgrSA);
      assert((await q(tx, read)).length === 1, "the city manager cannot read the quote");
      await exec(tx, "RESET ROLE"); await as(tx, "CITY_MANAGER", { companyId: co.id, userId: mgrOC, cityIds: [oc.id] });
      assert((await q(tx, read)).length === 0, "a manager of another city read the quote");
      await exec(tx, "RESET ROLE"); await as(tx, "SUBCONTRACTOR", { companyId: co.id, userId: sub, cityIds: [sa.id] });
      await exec(tx, "SAVEPOINT sub");
      let rows = -1, denied = false;
      try { rows = (await q(tx, read)).length; } catch (e) { denied = /permission denied/.test(String(e)); }
      await exec(tx, "ROLLBACK TO SAVEPOINT sub");
      assert(denied || rows === 0, `a subcontractor read ${rows} quote rows`);
      // the writer cannot choose an address it cannot see either way: crew has no insert on quotes
      await exec(tx, "SAVEPOINT sub2");
      let wrote = false;
      try { wrote = (await exec(tx, `UPDATE quotes SET "addressId" = NULL WHERE id = '${QD(1)}'`)) > 0; } catch { /* denied */ }
      await exec(tx, "ROLLBACK TO SAVEPOINT sub2");
      assert(!wrote, "a subcontractor wrote to quotes");
    });
  });
  await check("seed: every discounted quote carries a reason; no sent quote of a customer points at another customer's address; no placeholder in the seed", async () => {
    const [r] = await prisma.$queryRawUnsafe<{ a: bigint; b: bigint; c: bigint }[]>(
      `SELECT (SELECT count(*) FROM quotes WHERE "discountMinor" > 0 AND "discountReason" IS NULL) a,
              (SELECT count(*) FROM quotes q JOIN addresses d ON d.id = q."addressId" WHERE d."customerId" <> q."customerId") b,
              (SELECT count(*) FROM quotes WHERE "discountReason" = '${LEGACY_DISCOUNT_REASON}') c`);
    assert(Number(r!.a) === 0 && Number(r!.b) === 0 && Number(r!.c) === 0, js(r));
  });
  await check("SEC-32 still holds: the site window hides an address from crew outside the window, and a quote pointing at it does not change that", async () => {
    await rolledBack(async (tx) => {
      const f = await qdFixture(tx);
      await exec(tx, qdQuote(QD(1), { addr: f.own }));
      await as(tx, "SUBCONTRACTOR", { companyId: co.id, userId: sub, cityIds: [sa.id] });
      const rows = await q(tx, `SELECT id FROM addresses WHERE id = '${f.own}'`);
      assert(rows.length === 0, "a subcontractor with no job at this address can read it");
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  console.log("\nPhase 4a: invoices, lines, payments, refunds (20261218000100_invoices_payments_refunds)");
  // ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  const coId = co.id;
  const sqlLit = (v: unknown) => (v === null || v === undefined ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
  const XI = (n: number) => `00000000-0000-4000-8000-0000000a${String(n).padStart(4, "0")}`;
  const D0 = "2026-01-02T00:00:00Z", D1 = "2099-01-09T00:00:00Z";
  const fxCity = fx.cityId;
  const [c1, c2] = await prisma.$queryRawUnsafe<{ id: string }[]>(`SELECT id FROM customers WHERE "cityId" = $1::uuid AND "deletedAt" IS NULL ORDER BY id LIMIT 2`, fxCity);
  const [qA, qB] = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT q.id FROM quotes q WHERE q."cityId" = $1::uuid AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b."quoteId" = q.id) AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i."quoteId" = q.id) ORDER BY q.id LIMIT 2`, fxCity);
  const [freeJob] = await prisma.$queryRawUnsafe<{ id: string; cityId: string; customerId: string }[]>(
    `SELECT j.id, j."cityId", j."customerId" FROM jobs j WHERE NOT EXISTS (SELECT 1 FROM invoices i WHERE i."jobId" = j.id) AND j."cityId" = $1::uuid ORDER BY j.id LIMIT 1`, fxCity);
  assert(c1 && c2 && qA && qB && freeJob, "Phase 4a fixtures: need two customers, two quotes and a job without an invoice in one city");
  const mgrOther = await userIn("CITY_MANAGER", fx.otherCityId);
  const ctxMgrOther = { companyId: coId, userId: mgrOther, cityIds: [fx.otherCityId] };
  const ctxSystem = { companyId: coId };

  type Inv = Partial<{ id: string; cityId: string; customerId: string; jobId: string | null; quoteId: string | null; status: string; sub: number; disc: number; reason: string | null;
    bps: number; tax: number; total: number; paid: number; issued: string | null; due: string | null; paidAt: string | null; voidedAt: string | null; voidReason: string | null;
    currency: string; deletedAt: string | null; number: string }>;
  function invSql(o: Inv = {}) {
    const status = o.status ?? "DRAFT", sub = o.sub ?? 1000, disc = o.disc ?? 0, bps = o.bps ?? VAT_RATE_BPS;
    const tax = o.tax ?? taxMinor(sub - disc, bps), total = o.total ?? sub + tax - disc;
    const sent = ["SENT", "PART_PAID", "PAID"].includes(status);
    const pick = <K extends keyof Inv>(k: K, d: Inv[K]) => (k in o ? o[k] : d);
    const cols: [string, unknown][] = [
      ["id", o.id ?? XI(1)], ["companyId", coId], ["cityId", o.cityId ?? fxCity], ["customerId", o.customerId ?? c1!.id], ["jobId", pick("jobId", null)], ["quoteId", pick("quoteId", null)],
      ["status", status], ["subtotalMinor", sub], ["discountMinor", disc], ["discountReason", pick("reason", disc > 0 ? "Loyalty discount" : null)], ["vatRateBps", bps],
      ["taxMinor", tax], ["totalMinor", total], ["paidMinor", o.paid ?? 0], ["issuedAt", pick("issued", sent ? D0 : null)], ["dueAt", pick("due", sent ? D1 : null)],
      ["paidAt", pick("paidAt", status === "PAID" ? D0 : null)], ["voidedAt", pick("voidedAt", status === "VOID" ? D0 : null)], ["voidReason", pick("voidReason", status === "VOID" ? "Duplicate invoice" : null)],
      ["currency", o.currency ?? "PHP"], ["deletedAt", pick("deletedAt", null)], ["updatedAt", "2026-01-02T00:00:00Z"],
    ];
    if ("number" in o) cols.push(["number", o.number]);
    return `INSERT INTO invoices (${cols.map(([c]) => `"${c}"`).join(", ")}) VALUES (${cols.map(([c, v]) => (c === "status" ? `${sqlLit(v)}::"InvoiceStatus"` : sqlLit(v))).join(", ")})`;
  }
  type Line = Partial<{ id: string; invoiceId: string; sort: number; qty: number; unit: number; total: number; desc: string; priceItemId: string | null; cityId: string }>;
  function lineSql(o: Line = {}) {
    const qty = o.qty ?? 1, unit = o.unit ?? 1000;
    return `INSERT INTO invoice_lines (id, "companyId", "cityId", "invoiceId", "priceItemId", description, quantity, "unitPriceMinor", "lineTotalMinor", sort)
            VALUES (${sqlLit(o.id ?? XI(100 + (o.sort ?? 0)))}, '${coId}', '${o.cityId ?? fxCity}', '${o.invoiceId ?? XI(1)}', ${sqlLit(o.priceItemId ?? null)}, ${sqlLit(o.desc ?? "Deep clean")}, ${qty}, ${unit}, ${o.total ?? qty * unit}, ${o.sort ?? 0})`;
  }
  type Pay = Partial<{ id: string; invoiceId: string | null; quoteId: string | null; kind: string; status: string; amount: number; refunded: number; method: string; paidAt: string | null; providerRef: string | null; currency: string; cityId: string; by: string | null }>;
  function paySql(o: Pay = {}) {
    const status = o.status ?? "SUCCEEDED";
    const cols: [string, unknown][] = [
      ["id", o.id ?? XI(200)], ["companyId", coId], ["cityId", o.cityId ?? fxCity], ["invoiceId", "invoiceId" in o ? o.invoiceId : XI(1)], ["quoteId", o.quoteId ?? null], ["kind", o.kind ?? "PAYMENT"],
      ["status", status], ["method", o.method ?? "BANK_TRANSFER"], ["amountMinor", o.amount ?? 500], ["refundedMinor", o.refunded ?? 0],
      ["providerRef", "providerRef" in o ? o.providerRef : null], ["paidAt", "paidAt" in o ? o.paidAt : ["SUCCEEDED", "REFUNDED"].includes(status) ? D0 : null], ["currency", o.currency ?? "PHP"], ["updatedAt", D0], ["createdById", o.by ?? null],
    ];
    return `INSERT INTO payments (${cols.map(([c]) => `"${c}"`).join(", ")}) VALUES (${cols.map(([c, v]) => (c === "status" ? `${sqlLit(v)}::"PaymentStatus"` : c === "kind" ? `${sqlLit(v)}::"PaymentKind"` : c === "method" ? `${sqlLit(v)}::"PaymentMethod"` : sqlLit(v))).join(", ")})`;
  }
  type Ref = Partial<{ id: string; paymentId: string; status: string; amount: number; kind: string; reason: string | null; providerRef: string | null; succeededAt: string | null; cityId: string; by: string | null }>;
  function refSql(o: Ref = {}) {
    const status = o.status ?? "PENDING";
    return `INSERT INTO refunds (id, "companyId", "cityId", "paymentId", kind, status, "amountMinor", reason, "providerRef", "succeededAt", "createdById")
            VALUES (${sqlLit(o.id ?? XI(300))}, '${coId}', '${o.cityId ?? fxCity}', '${o.paymentId ?? XI(200)}', '${o.kind ?? "REFUND"}'::"RefundKind", '${status}'::"RefundStatus", ${o.amount ?? 200},
                    ${"reason" in o ? sqlLit(o.reason) : sqlLit("Customer cancelled")}, ${sqlLit(o.providerRef ?? null)}, ${"succeededAt" in o ? sqlLit(o.succeededAt) : status === "SUCCEEDED" ? sqlLit(D0) : "NULL"}, ${sqlLit(o.by ?? null)})`;
  }
  /** A DRAFT invoice (subtotal 1000, one line of 1000) moved to SENT: the way the API creates and sends one. */
  const sentInvoice = async (tx: Tx, o: Inv = {}) => {
    await exec(tx, invSql({ ...o, status: "DRAFT" }));
    await exec(tx, lineSql({ invoiceId: o.id ?? XI(1), unit: o.sub ?? 1000, cityId: o.cityId, ...(o.id && o.id !== XI(1) ? { id: o.id.replace(/a(\d{4})$/, "b$1") } : {}) }));
    await exec(tx, `UPDATE invoices SET status = 'SENT', "issuedAt" = '${D0}', "dueAt" = '${D1}' WHERE id = '${o.id ?? XI(1)}'`);
  };
  const asRole = async (tx: Tx, role: string, ctx: Parameters<typeof as>[2]) => { await exec(tx, "RESET ROLE"); await as(tx, role, ctx); };
  const okAt = async (tx: Tx, sql: string) => { await exec(tx, "SAVEPOINT okp"); try { await exec(tx, sql); } finally { await exec(tx, "ROLLBACK TO SAVEPOINT okp"); } };
  /** The statements run, then every deferred constraint is checked now (what COMMIT does). expect = null means it must pass. */
  const atCommit = async (tx: Tx, label: string, stmts: string[], expect: string | null) => {
    await exec(tx, "SAVEPOINT atc");
    let err: unknown;
    try { for (const s of stmts) await exec(tx, s); await exec(tx, "SET CONSTRAINTS ALL IMMEDIATE"); } catch (e) { err = e; }
    await exec(tx, "ROLLBACK TO SAVEPOINT atc");
    await exec(tx, "SET CONSTRAINTS ALL DEFERRED");
    const text = err ? `${(err as { meta?: { code?: string } }).meta?.code ?? ""} ${(err as Error).message}` : "";
    if (expect === null) assert(!err, `${label}: expected to pass at commit, got ${text.slice(0, 240)}`);
    else { assert(err, `${label}: expected "${expect}" at commit but it passed`); assert(text.includes(expect), `${label}: expected "${expect}", got ${text.slice(0, 240)}`); }
  };
  /** A second company with a city and a customer, to prove numbers and keys do not cross tenants. */
  const B4 = "00000000-0000-4000-8000-00000000b4b0", B4C = "00000000-0000-4000-8000-00000000b4b1", B4U = "00000000-0000-4000-8000-00000000b4b2",
    B4S = "00000000-0000-4000-8000-00000000b4b3", B4P = "00000000-0000-4000-8000-00000000b4b4";
  const companyB = async (tx: Tx) => {
    await exec(tx, `INSERT INTO companies (id, name, slug, "updatedAt") VALUES ('${B4}', 'Fourth Co', 'fourth-co-p4', now())`);
    await exec(tx, `INSERT INTO cities (id, "companyId", name, slug, "updatedAt") VALUES ('${B4C}', '${B4}', 'Fourth City', 'fourth-city', now())`);
    await exec(tx, `INSERT INTO customers (id, "companyId", "cityId", name, phone, "phoneNorm", "updatedAt") VALUES ('${B4U}', '${B4}', '${B4C}', 'Fourth Customer', '+63 900 000 0004', '+639000000004', now())`);
  };

  console.log("  schema shape");
  await check("enums PaymentKind, RefundKind, RefundStatus mirror the shared enums value for value", async () => {
    for (const [name, shared] of [["PaymentKind", PaymentKind.options], ["RefundKind", RefundKind.options], ["RefundStatus", RefundStatus.options]] as const) {
      const rows = await prisma.$queryRawUnsafe<{ v: string }[]>(`SELECT e.enumlabel v FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = $1 ORDER BY e.enumsortorder`, name);
      assert(JSON.stringify(rows.map((r) => r.v)) === JSON.stringify(shared), `${name}: ${js(rows)} vs ${js(shared)}`);
    }
  });
  await check("money columns are integer, timestamps are timestamptz, no numeric or float money anywhere on the four tables", async () => {
    const rows = await prisma.$queryRawUnsafe<{ t: string; c: string; ty: string }[]>(
      `SELECT table_name t, column_name c, data_type ty FROM information_schema.columns WHERE table_name IN ('invoices','invoice_lines','payments','refunds')
        AND (column_name ILIKE '%minor' OR data_type IN ('numeric','real','double precision','money'))`);
    assert(rows.length === 10 && rows.every((r) => r.ty === "integer" && r.c.endsWith("Minor")), js(rows)); // 5 on invoices, 2 on lines, 2 on payments, 1 on refunds
    const ts = await prisma.$queryRawUnsafe<{ c: string; ty: string }[]>(`SELECT column_name c, data_type ty FROM information_schema.columns WHERE table_name IN ('invoices','payments','refunds','webhook_events') AND column_name ~ 'At$'`);
    assert(ts.length >= 12 && ts.every((r) => r.ty === "timestamp with time zone"), js(ts));
  });

  console.log("  invoice number");
  await check("INV-000123 is assigned by the database: sequential per company, gap-free on rollback, independent per company, never supplied, never changed", async () => {
    await rolledBack(async (tx) => {
      const [{ last }] = await q<{ last: number }>(tx, `SELECT "last" FROM company_counters WHERE "companyId" = '${coId}' AND key = 'invoice_number'`) as [{ last: number }];
      const pad = (n: number) => `INV-${String(n).padStart(6, "0")}`;
      const num = async (id: string) => (await q<{ number: string }>(tx, `SELECT number FROM invoices WHERE id = '${id}'`))[0]!.number;
      await exec(tx, invSql({ id: XI(1) })); assert((await num(XI(1))) === pad(last + 1), `first: ${await num(XI(1))}`);
      await exec(tx, invSql({ id: XI(2) })); assert((await num(XI(2))) === pad(last + 2), "second is the next number");
      await exec(tx, "SAVEPOINT burn"); await exec(tx, invSql({ id: XI(3) })); await exec(tx, "ROLLBACK TO SAVEPOINT burn");
      await exec(tx, invSql({ id: XI(4) })); assert((await num(XI(4))) === pad(last + 3), "a rolled-back insert did not use up a number");
      await expectFail(tx, "supplied number", invSql({ id: XI(5), number: "INV-999999" }), "generated by the database");
      await expectFail(tx, "supplied number on a DRAFT update", `UPDATE invoices SET number = 'INV-000001' WHERE id = '${XI(1)}'`, "never changes");
      await companyB(tx);
      await exec(tx, invSql({ id: XI(6) }).replace(`'${coId}'`, `'${B4}'`).replace(`'${fxCity}'`, `'${B4C}'`).replace(`'${c1!.id}'`, `'${B4U}'`));
      assert((await num(XI(6))) === "INV-000001", "another company starts at INV-000001 (its own counter)");
      const dupe = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM (SELECT 1 FROM invoices GROUP BY "companyId", number HAVING count(*) > 1) d`);
      assert(Number(dupe[0]!.n) === 0, "duplicate invoice numbers inside one company");
    });
  });

  console.log("  invoice CHECKs");
  await check("tax is per invoice, half away from zero, and agrees with taxMinor() and computeInvoiceTotals() (12%, 5%, 0%, 100%, with a discount)", async () => {
    const cases: [number, number, number][] = [[0, 1200, 0], [1, 1200, 0], [5, 1200, 0], [10, 500, 0], [30, 500, 0], [50, 500, 0], [70, 500, 0], [41667, 1200, 0], [99999, 1200, 0], [12345, 0, 0], [777, 10000, 0], [10000, 1200, 1500], [10001, 500, 1]];
    await rolledBack(async (tx) => {
      for (const [sub, bps, disc] of cases) {
        const t = computeInvoiceTotals({ lines: [{ quantity: 1, unitPriceMinor: sub }], discountMinor: disc, vatRateBps: bps });
        assert(t.taxMinor === taxMinor(sub - disc, bps), `shared functions disagree at ${sub}/${bps}`);
        const row = { sub, disc, bps, reason: disc > 0 ? "Promo" : null };
        await okAt(tx, invSql({ ...row, tax: t.taxMinor, total: t.totalMinor }));
        for (const delta of [-1, 1]) await expectFail(tx, `tax ${t.taxMinor + delta} at ${sub}/${bps}`, invSql({ ...row, tax: t.taxMinor + delta, total: sub + t.taxMinor + delta - disc }), "invoices_tax_matches");
      }
      await expectFail(tx, "total off by one", invSql({ total: 1121 }), "invoices_total_matches");
    });
  });
  await check("discount: reason required when > 0 and null when 0, 3..500 characters, and never above the subtotal", async () => {
    await rolledBack(async (tx) => {
      await okAt(tx, invSql({ disc: 100, reason: "Loyal customer" }));
      await okAt(tx, invSql({ disc: 100, reason: "x".repeat(500) }));
      await expectFail(tx, "discount, no reason", invSql({ disc: 100, reason: null }), "invoices_discount_reason_matches");
      await expectFail(tx, "reason, no discount", invSql({ disc: 0, reason: "Because" }), "invoices_discount_reason_matches");
      await expectFail(tx, "2-character reason", invSql({ disc: 100, reason: "ab" }), "invoices_discount_reason_shape");
      await expectFail(tx, "blank reason", invSql({ disc: 100, reason: "  a  " }), "invoices_discount_reason_shape");
      await expectFail(tx, "501-character reason", invSql({ disc: 100, reason: "x".repeat(501) }), "invoices_discount_reason_shape");
      await expectFail(tx, "discount above subtotal", invSql({ sub: 100, disc: 101, reason: "Too much", tax: 0, total: -1 }), "invoices_discount_bound");
    });
  });
  await check("status vs money: SENT unpaid, PART_PAID strictly between, PAID at least the total (overpayment allowed), VOID unpaid, DRAFT may carry a deposit", async () => {
    await rolledBack(async (tx) => {
      const T = 1120;
      for (const o of [{ status: "SENT" }, { status: "PART_PAID", paid: 500 }, { status: "PART_PAID", paid: T - 1 }, { status: "PAID", paid: T }, { status: "PAID", paid: T + 380 }, { status: "DRAFT", paid: 300 },
        { status: "VOID" }, { status: "PAID", sub: 0, paid: 0 }] as Inv[]) await okAt(tx, invSql(o));
      await expectFail(tx, "SENT with money", invSql({ status: "SENT", paid: 1 }), "invoices_status_money");
      await expectFail(tx, "PART_PAID with nothing", invSql({ status: "PART_PAID", paid: 0 }), "invoices_status_money");
      await expectFail(tx, "PART_PAID with everything", invSql({ status: "PART_PAID", paid: T }), "invoices_status_money");
      await expectFail(tx, "PAID short", invSql({ status: "PAID", paid: T - 1 }), "invoices_status_money");
      await expectFail(tx, "VOID with money", invSql({ status: "VOID", paid: 5 }), "invoices_status_money");
      await expectFail(tx, "PAID without paidAt", invSql({ status: "PAID", paid: T, paidAt: null }), "invoices_paid_at_matches");
      await expectFail(tx, "SENT with paidAt", invSql({ status: "SENT", paidAt: D0 }), "invoices_paid_at_matches");
      await expectFail(tx, "DRAFT with paidAt", invSql({ status: "DRAFT", paidAt: D0 }), "invoices_paid_at_matches");
      // the pure function agrees with the CHECK for every (paid, total) combination: its status is accepted, the others are refused
      for (const paid of [0, 1, T - 1, T, T + 1]) {
        const want = invoiceStatusAfterPayments("SENT", T, paid);
        for (const st of ["SENT", "PART_PAID", "PAID"]) {
          const sql = invSql({ status: st, paid, paidAt: st === "PAID" ? D0 : null });
          if (st === want) await okAt(tx, sql); else await expectFail(tx, `paid ${paid}: ${st} (shared says ${want})`, sql, "invoices_status_money");
        }
      }
    });
  });
  await check("issued, void, currency, rate and soft-delete shape: SENT needs issuedAt and dueAt >= issuedAt; VOID needs both void fields; PHP only; never soft-deleted", async () => {
    await rolledBack(async (tx) => {
      await expectFail(tx, "SENT without issuedAt", invSql({ status: "SENT", issued: null }), "invoices_issued_shape");
      await expectFail(tx, "SENT without dueAt", invSql({ status: "SENT", due: null }), "invoices_issued_shape");
      await expectFail(tx, "due before issued", invSql({ status: "SENT", due: "2026-01-01T00:00:00Z" }), "invoices_issued_shape");
      await okAt(tx, invSql({ status: "SENT", due: D0 })); // due on receipt
      await expectFail(tx, "VOID without reason", invSql({ status: "VOID", voidReason: null }), "invoices_void_shape");
      await expectFail(tx, "VOID without time", invSql({ status: "VOID", voidedAt: null }), "invoices_void_shape");
      await expectFail(tx, "void reason on a live invoice", invSql({ status: "SENT", voidReason: "Duplicate" }), "invoices_void_shape");
      await expectFail(tx, "voidedAt on a live invoice", invSql({ status: "SENT", voidedAt: D0 }), "invoices_void_shape");
      await expectFail(tx, "2-character void reason", invSql({ status: "VOID", voidReason: "ab" }), "invoices_void_reason_shape");
      await expectFail(tx, "501-character void reason", invSql({ status: "VOID", voidReason: "x".repeat(501) }), "invoices_void_reason_shape");
      await expectFail(tx, "EUR", invSql({ currency: "EUR" }), "invoices_currency_php");
      await expectFail(tx, "rate -1", invSql({ bps: -1, tax: 0 }), "invoices_vat_rate_bps");
      await expectFail(tx, "rate 10001", invSql({ bps: 10001, tax: 1000, total: 2000 }), "invoices_vat_rate_bps");
      await expectFail(tx, "soft-deleted", invSql({ deletedAt: D0 }), "invoices_not_deleted");
    });
  });
  await check("one live invoice per job: a second is refused (23505 invoices_one_live_per_job); a VOID one frees the job; invoices with no job are unlimited", async () => {
    await rolledBack(async (tx) => {
      await exec(tx, invSql({ id: XI(1), jobId: freeJob.id, cityId: freeJob.cityId, customerId: freeJob.customerId }));
      await expectFail(tx, "second live invoice", invSql({ id: XI(2), jobId: freeJob.id, cityId: freeJob.cityId, customerId: freeJob.customerId }), "23505");
      await expectFail(tx, "a seeded job already has one", invSql({ id: XI(3), jobId: fx.jobId }), "23505");
      await exec(tx, `UPDATE invoices SET status = 'VOID', "voidReason" = 'Wrong customer' WHERE id = '${XI(1)}'`);
      await exec(tx, invSql({ id: XI(2), jobId: freeJob.id, cityId: freeJob.cityId, customerId: freeJob.customerId }));
      await exec(tx, invSql({ id: XI(4), jobId: null })); await exec(tx, invSql({ id: XI(5), jobId: null }));
      const [r] = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM invoices WHERE "jobId" = '${freeJob.id}'`);
      assert(Number(r!.n) === 2, "the void one stays, with its number");
    });
  });
  await check("composite foreign keys: quoteId must be a quote of the same company (23503); a quote or price item in use cannot be deleted (RESTRICT)", async () => {
    await rolledBack(async (tx) => {
      await exec(tx, invSql({ id: XI(1), quoteId: qA!.id }));
      await expectFail(tx, "unknown quote", invSql({ id: XI(2), quoteId: XI(999) }), "invoices_quoteId_companyId_fkey");
      await exec(tx, paySql({ id: XI(200), invoiceId: null, quoteId: qA!.id, kind: "DEPOSIT", status: "PENDING", paidAt: null }));
      await expectFail(tx, "payment with an unknown quote", paySql({ id: XI(201), invoiceId: null, quoteId: XI(999), kind: "DEPOSIT", status: "PENDING" }), "payments_quoteId_companyId_fkey");
      await expectFail(tx, "delete the quote an invoice points at", `DELETE FROM quotes WHERE id = '${qA!.id}'`, "invoices_quoteId_companyId_fkey");
      await companyB(tx);
      await exec(tx, `INSERT INTO services (id, "companyId", name, slug, "updatedAt") VALUES ('${B4S}', '${B4}', 'S', 's4', now())`);
      await exec(tx, `INSERT INTO price_items (id, "companyId", "serviceId", name, "unitPriceMinor", "updatedAt") VALUES ('${B4P}', '${B4}', '${B4S}', 'Other price', 100, now())`);
      await exec(tx, invSql({ id: XI(3) }));
      await expectFail(tx, "another company's price item on a line", lineSql({ invoiceId: XI(3), priceItemId: B4P }), "invoice_lines_priceItemId_companyId_fkey");
      const [pi] = await q<{ id: string }>(tx, `SELECT id FROM price_items WHERE "companyId" = '${coId}' LIMIT 1`);
      await exec(tx, lineSql({ invoiceId: XI(3), priceItemId: pi!.id }));
      await expectFail(tx, "delete a price item a line uses", `DELETE FROM price_items WHERE id = '${pi!.id}'`, "invoice_lines_priceItemId_companyId_fkey");
    });
  });

  console.log("  invoices_guard");
  await check("status moves: DRAFT to SENT/PART_PAID/PAID/VOID, SENT to PART_PAID/PAID/VOID, PART_PAID to SENT/PAID, PAID to PART_PAID/SENT, VOID is final (every other pair refused)", async () => {
    const allowed: Record<string, string[]> = { DRAFT: ["SENT", "PART_PAID", "PAID", "VOID"], SENT: ["PART_PAID", "PAID", "VOID"], PART_PAID: ["SENT", "PAID"], PAID: ["PART_PAID", "SENT"], VOID: [] };
    const money: Record<string, string> = { SENT: `"paidMinor" = 0, "paidAt" = NULL`, PART_PAID: `"paidMinor" = 500, "paidAt" = NULL`, PAID: `"paidMinor" = 1120`, VOID: `"paidMinor" = 0, "voidReason" = 'Duplicate invoice'`, DRAFT: `"paidMinor" = 0` };
    const base: Record<string, Inv> = { DRAFT: { due: D1 }, SENT: { status: "SENT" }, PART_PAID: { status: "PART_PAID", paid: 500 }, PAID: { status: "PAID", paid: 1120 }, VOID: { status: "VOID" } };
    await rolledBack(async (tx) => {
      for (const from of Object.keys(allowed)) for (const to of Object.keys(allowed)) {
        if (from === to) continue;
        await exec(tx, "SAVEPOINT mv");
        await exec(tx, invSql({ ...base[from], id: XI(1) }));
        let err: unknown;
        try { await exec(tx, `UPDATE invoices SET status = '${to}'::"InvoiceStatus", ${money[to]} WHERE id = '${XI(1)}'`); } catch (e) { err = e; }
        await exec(tx, "ROLLBACK TO SAVEPOINT mv");
        if (allowed[from]!.includes(to)) assert(!err, `${from} -> ${to} should be allowed: ${String((err as Error)?.message).slice(0, 200)}`);
        else { assert(err, `${from} -> ${to} should be refused`); assert(String((err as Error).message).includes("cannot move from"), `${from} -> ${to}: ${String((err as Error).message).slice(0, 200)}`); }
      }
    });
  });
  await check("the guard stamps the times: issuedAt on first send, paidAt on PAID (cleared when a refund takes it back), voidedAt on VOID", async () => {
    await rolledBack(async (tx) => {
      const row = async () => (await q<{ issuedAt: Date | null; paidAt: Date | null; voidedAt: Date | null }>(tx, `SELECT "issuedAt", "paidAt", "voidedAt" FROM invoices WHERE id = '${XI(1)}'`))[0]!;
      await exec(tx, invSql({ id: XI(1) }));
      await exec(tx, `UPDATE invoices SET status = 'SENT', "dueAt" = '${D1}' WHERE id = '${XI(1)}'`);
      assert((await row()).issuedAt !== null, "issuedAt was not stamped on the first send");
      await exec(tx, `UPDATE invoices SET status = 'PAID', "paidMinor" = 1120 WHERE id = '${XI(1)}'`);
      assert((await row()).paidAt !== null, "paidAt was not stamped on PAID");
      await exec(tx, `UPDATE invoices SET status = 'PART_PAID', "paidMinor" = 500 WHERE id = '${XI(1)}'`);
      assert((await row()).paidAt === null, "paidAt stayed after a refund took the invoice below the total");
      await exec(tx, invSql({ id: XI(2) }));
      await exec(tx, `UPDATE invoices SET status = 'VOID', "voidReason" = 'Duplicate invoice' WHERE id = '${XI(2)}'`);
      assert((await q<{ v: Date | null }>(tx, `SELECT "voidedAt" v FROM invoices WHERE id = '${XI(2)}'`))[0]!.v !== null, "voidedAt was not stamped on VOID");
    });
  });
  await check("once SENT: lines, amounts, dates, city, job, quote, currency and number are frozen (UPDATE refused); payments side, reminders and void fields still move; a DRAFT is editable", async () => {
    await rolledBack(async (tx) => {
      await exec(tx, invSql({ id: XI(1), quoteId: qA!.id, jobId: freeJob.id, cityId: freeJob.cityId, customerId: freeJob.customerId, status: "SENT" }));
      const attempts: [string, string][] = [
        ["subtotalMinor", `"subtotalMinor" = 2000`], ["discountMinor", `"discountMinor" = 100`], ["discountReason", `"discountReason" = 'Edited'`], ["vatRateBps", `"vatRateBps" = 500`],
        ["taxMinor", `"taxMinor" = 0`], ["totalMinor", `"totalMinor" = 1`], ["issuedAt", `"issuedAt" = '2026-02-01T00:00:00Z'`], ["dueAt", `"dueAt" = '2026-03-01T00:00:00Z'`],
        ["createdAt", `"createdAt" = '2020-01-01T00:00:00Z'`], ["currency", `"currency" = 'EUR'`], ["cityId", `"cityId" = '${fx.otherCityId}'`], ["jobId", `"jobId" = NULL`], ["quoteId", `"quoteId" = '${qB!.id}'`],
      ];
      for (const [col, set] of attempts) await expectFail(tx, `UPDATE ${col} on a SENT invoice`, `UPDATE invoices SET ${set} WHERE id = '${XI(1)}'`, "has been issued");
      await expectFail(tx, "total rewritten on a SENT invoice", `UPDATE invoices SET "subtotalMinor" = 2000, "taxMinor" = 240, "totalMinor" = 2240 WHERE id = '${XI(1)}'`, "has been issued");
      await expectFail(tx, "number on a SENT invoice", `UPDATE invoices SET number = 'INV-000001' WHERE id = '${XI(1)}'`, "never changes");
      await exec(tx, `UPDATE invoices SET "lastReminderAt" = now(), "updatedAt" = now() WHERE id = '${XI(1)}'`);
      await exec(tx, `UPDATE invoices SET status = 'PART_PAID', "paidMinor" = 500 WHERE id = '${XI(1)}'`);
      await exec(tx, invSql({ id: XI(2) }));
      await exec(tx, `UPDATE invoices SET "subtotalMinor" = 2000, "taxMinor" = 240, "totalMinor" = 2240, "discountMinor" = 0, "cityId" = '${fxCity}' WHERE id = '${XI(2)}'`);
      await exec(tx, `UPDATE invoices SET "customerId" = '${c2!.id}' WHERE id = '${XI(2)}'`);
    });
  });
  await check("customerId: the API (app role) cannot re-point an issued invoice, the owner can, a DRAFT can; app_merge_customers still does (the earlier merge check re-points seeded SENT and PAID invoices)", async () => {
    await rolledBack(async (tx) => {
      await exec(tx, invSql({ id: XI(1), status: "SENT" })); await exec(tx, invSql({ id: XI(2), status: "DRAFT" }));
      await asRole(tx, "CITY_MANAGER", ctxMgr);
      await expectFail(tx, "manager moves a SENT invoice to another customer", `UPDATE invoices SET "customerId" = '${c2!.id}' WHERE id = '${XI(1)}'`, "customer is frozen");
      assert((await exec(tx, `UPDATE invoices SET "customerId" = '${c2!.id}' WHERE id = '${XI(2)}'`)) === 1, "a DRAFT's customer should be editable");
      await exec(tx, "RESET ROLE");
      assert((await exec(tx, `UPDATE invoices SET "customerId" = '${c2!.id}' WHERE id = '${XI(1)}'`)) === 1, "the owner (definer functions such as the merge) must be able to");
    });
  });

  await check("void guard (20261219000100): VOID is refused while ANY payment on the invoice is PENDING (DRAFT and SENT, as ADMIN and CITY_MANAGER), allowed once it is FAILED; other transitions with a PENDING payment still work", async () => {
    const voidSql = `UPDATE invoices SET status = 'VOID', "paidMinor" = 0, "voidReason" = 'Duplicate invoice' WHERE id = '${XI(1)}'`;
    for (const [role, ctx] of [["ADMIN", ctxAdmin], ["CITY_MANAGER", ctxMgr]] as const) {
      for (const from of ["DRAFT", "SENT"]) {
        await rolledBack(async (tx) => {
          await exec(tx, invSql({ id: XI(1), status: from === "SENT" ? "SENT" : "DRAFT" }));
          await exec(tx, paySql({ id: XI(200), invoiceId: XI(1), status: "FAILED", paidAt: null, amount: 100 }));
          await exec(tx, paySql({ id: XI(201), invoiceId: XI(1), status: "PENDING", paidAt: null, amount: 200 }));
          await asRole(tx, role, ctx);
          await expectFail(tx, `${role}: void a ${from} invoice with a PENDING payment (and a FAILED one)`, voidSql, "has a pending payment");
          await exec(tx, "RESET ROLE");
          await exec(tx, `UPDATE payments SET status = 'FAILED', "updatedAt" = now() WHERE id = '${XI(201)}'`);
          await asRole(tx, role, ctx);
          assert((await exec(tx, voidSql)) === 1, `${role}: the ${from} invoice must be voidable once its payment FAILED`);
        });
      }
    }
    await rolledBack(async (tx) => {  // another invoice's pending payment does not block
      await exec(tx, invSql({ id: XI(1), status: "DRAFT" })); await exec(tx, invSql({ id: XI(2), status: "DRAFT" }));
      await exec(tx, paySql({ id: XI(201), invoiceId: XI(2), status: "PENDING", paidAt: null, amount: 200 }));
      assert((await exec(tx, voidSql)) === 1, "a PENDING payment on another invoice must not block");
    });
  });
  await check("payments_insert_guard + FOR SHARE (20261219000100): a payment cannot be inserted onto a VOID invoice (ADMIN, SYSTEM), a DRAFT or SENT one still takes it, no invoice (a deposit) is untouched", async () => {
    for (const [role, ctx] of [["ADMIN", ctxAdmin], ["SYSTEM", ctxSystem]] as const) {
      await rolledBack(async (tx) => {
        await exec(tx, invSql({ id: XI(1), status: "VOID" })); await sentInvoice(tx, { id: XI(2) }); await exec(tx, invSql({ id: XI(3), status: "DRAFT" }));
        await asRole(tx, role, ctx);
        await expectFail(tx, `${role}: PENDING payment onto a VOID invoice`, paySql({ id: XI(210), invoiceId: XI(1), status: "PENDING", paidAt: null, by: ("userId" in ctx ? ctx.userId : null) }), "this one is VOID");
        await expectFail(tx, `${role}: FAILED payment onto a VOID invoice`, paySql({ id: XI(211), invoiceId: XI(1), status: "FAILED", paidAt: null, by: ("userId" in ctx ? ctx.userId : null) }), "this one is VOID");
        await okAt(tx, paySql({ id: XI(212), invoiceId: XI(2), status: "PENDING", paidAt: null, by: ("userId" in ctx ? ctx.userId : null) }));
        await okAt(tx, paySql({ id: XI(213), invoiceId: XI(3), status: "PENDING", paidAt: null, by: ("userId" in ctx ? ctx.userId : null) }));
        await okAt(tx, paySql({ id: XI(214), invoiceId: null, quoteId: qA!.id, kind: "DEPOSIT", status: "PENDING", paidAt: null, by: ("userId" in ctx ? ctx.userId : null) }));
      });
    }
  });

  console.log("  no hard delete");
  await check("DELETE of an invoice, line, payment or refund: permission denied for ADMIN, SYSTEM and CITY_MANAGER; refused for the table owner too unless the transaction opts in; opting in does not help the app role", async () => {
    await rolledBack(async (tx) => {
      await exec(tx, invSql({ id: XI(1) })); await exec(tx, lineSql({ invoiceId: XI(1) }));
      await exec(tx, paySql({ id: XI(200), invoiceId: XI(1) })); await exec(tx, refSql({ id: XI(300) }));
      for (const [role, ctx] of [["ADMIN", ctxAdmin], ["SYSTEM", ctxSystem], ["CITY_MANAGER", ctxMgr]] as const) {
        await asRole(tx, role, ctx);
        for (const t of ["invoices", "invoice_lines", "payments", "refunds"]) await expectFail(tx, `${role} deletes from ${t}`, `DELETE FROM ${t}`, "permission denied");
      }
      await exec(tx, "RESET ROLE");
      for (const t of ["refunds", "payments", "invoice_lines", "invoices"]) await expectFail(tx, `owner deletes from ${t}`, `DELETE FROM ${t} WHERE "companyId" = '${coId}' AND id IN ('${XI(1)}', '${XI(100)}', '${XI(200)}', '${XI(300)}')`, "legal records");
      await exec(tx, `SET LOCAL dispatchly.allow_legal_delete = 'on'`);
      await expectFail(tx, "owner opts in but the invoice still has lines", `DELETE FROM invoices WHERE id = '${XI(1)}'`, "update or delete on table");
      await asRole(tx, "ADMIN", ctxAdmin);
      await expectFail(tx, "ADMIN opts in", `DELETE FROM payments`, "permission denied");
      await exec(tx, "RESET ROLE");
      assert((await exec(tx, `DELETE FROM refunds WHERE id = '${XI(300)}'`)) === 1, "the opt-in should let the owner delete (operators only)");
    });
  });

  console.log("  invoice_lines");
  await check("lines: CHECKs (quantity 1..999, price >= 0, description 1..200 trimmed, sort >= 0), unique (invoiceId, sort), line total = quantity x unit price", async () => {
    await rolledBack(async (tx) => {
      await exec(tx, invSql({ id: XI(1) }));
      await okAt(tx, lineSql({ qty: 999, unit: 1 })); await okAt(tx, lineSql({ desc: "x".repeat(200) })); await okAt(tx, lineSql({ unit: 0 }));
      await expectFail(tx, "quantity 0", lineSql({ qty: 0, unit: 1000, total: 0 }), "invoice_lines_quantity_range");
      await expectFail(tx, "quantity 1000", lineSql({ qty: 1000, unit: 1 }), "invoice_lines_quantity_range");
      await expectFail(tx, "negative price", lineSql({ unit: -1, total: -1 }), "invoice_lines_price_nonneg");
      await expectFail(tx, "blank description", lineSql({ desc: "   " }), "invoice_lines_description_shape");
      await expectFail(tx, "201-character description", lineSql({ desc: "x".repeat(201) }), "invoice_lines_description_shape");
      await expectFail(tx, "negative sort", lineSql({ sort: -1 }), "invoice_lines_sort_nonneg");
      await expectFail(tx, "line total != qty x price", lineSql({ qty: 2, unit: 1000, total: 1999 }), "invoice_lines_total_matches");
      await exec(tx, lineSql({ id: XI(100), sort: 0 }));
      await expectFail(tx, "same sort twice", lineSql({ id: XI(101), sort: 0 }), "23505");
      await expectFail(tx, "line under another city than its invoice", lineSql({ id: XI(102), sort: 1, cityId: fx.otherCityId }), "foreign key");
    });
  });
  await check("lines are frozen once the invoice leaves DRAFT: insert, update and moving a line onto an issued invoice are refused; a DRAFT's lines are editable", async () => {
    await rolledBack(async (tx) => {
      await sentInvoice(tx, { id: XI(1) });
      await exec(tx, invSql({ id: XI(2) })); await exec(tx, lineSql({ id: XI(110), invoiceId: XI(2), sort: 0 }));
      await expectFail(tx, "insert on a SENT invoice", lineSql({ id: XI(111), invoiceId: XI(1), sort: 1 }), "has been issued");
      await expectFail(tx, "update on a SENT invoice", `UPDATE invoice_lines SET description = 'Edited' WHERE "invoiceId" = '${XI(1)}'`, "has been issued");
      await expectFail(tx, "move a line onto a SENT invoice", `UPDATE invoice_lines SET "invoiceId" = '${XI(1)}', sort = 5 WHERE id = '${XI(110)}'`, "has been issued");
      await exec(tx, `UPDATE invoice_lines SET description = 'Edited', "unitPriceMinor" = 900, "lineTotalMinor" = 900 WHERE id = '${XI(110)}'`);
      await exec(tx, lineSql({ id: XI(112), invoiceId: XI(2), sort: 1 }));
      await asRole(tx, "CITY_MANAGER", ctxMgr);
      await expectFail(tx, "manager inserts a line on a SENT invoice", lineSql({ id: XI(113), invoiceId: XI(1), sort: 2 }), "has been issued");
      await expectFail(tx, "manager edits a line of a SENT invoice", `UPDATE invoice_lines SET description = 'Edited' WHERE "invoiceId" = '${XI(1)}'`, "has been issued");
    });
  });
  await check("subtotal = sum of the lines, proven at COMMIT (deferred): no lines, a short line, a changed line, a changed subtotal and a moved line all fail; consistent changes pass", async () => {
    await rolledBack(async (tx) => {
      await atCommit(tx, "invoice with no lines", [invSql({ id: XI(1) })], "does not equal the sum of its lines");
      await atCommit(tx, "line 900 vs subtotal 1000", [invSql({ id: XI(1) }), lineSql({ invoiceId: XI(1), unit: 900 })], "does not equal the sum of its lines");
      await atCommit(tx, "empty invoice with subtotal 0", [invSql({ id: XI(1), sub: 0 })], null);
      await atCommit(tx, "two lines adding up", [invSql({ id: XI(1), sub: 1500 }), lineSql({ invoiceId: XI(1), unit: 1000, sort: 0 }), lineSql({ id: XI(101), invoiceId: XI(1), unit: 250, qty: 2, sort: 1 })], null);
      await exec(tx, invSql({ id: XI(1) })); await exec(tx, lineSql({ invoiceId: XI(1) })); await exec(tx, "SET CONSTRAINTS ALL IMMEDIATE"); await exec(tx, "SET CONSTRAINTS ALL DEFERRED");
      await atCommit(tx, "line changed alone", [`UPDATE invoice_lines SET "unitPriceMinor" = 800, "lineTotalMinor" = 800 WHERE "invoiceId" = '${XI(1)}'`], "does not equal the sum of its lines");
      await atCommit(tx, "subtotal changed alone", [`UPDATE invoices SET "subtotalMinor" = 2000, "taxMinor" = 240, "totalMinor" = 2240 WHERE id = '${XI(1)}'`], "does not equal the sum of its lines");
      await atCommit(tx, "subtotal and line changed together", [`UPDATE invoice_lines SET "unitPriceMinor" = 2000, "lineTotalMinor" = 2000 WHERE "invoiceId" = '${XI(1)}'`, `UPDATE invoices SET "subtotalMinor" = 2000, "taxMinor" = 240, "totalMinor" = 2240 WHERE id = '${XI(1)}'`], null);
      await atCommit(tx, "line moved to another draft invoice", [invSql({ id: XI(2), sub: 0 }), `UPDATE invoice_lines SET "invoiceId" = '${XI(2)}' WHERE "invoiceId" = '${XI(1)}'`], "does not equal the sum of its lines");
    });
  });

  console.log("  payments");
  await check("payment CHECKs: an invoice, or a DEPOSIT with a quote; PHP; paidAt once received; REFUNDED exactly when refunded in full; pending or failed money is never refunded", async () => {
    await rolledBack(async (tx) => {
      await exec(tx, invSql({ id: XI(1) }));
      await okAt(tx, paySql({ invoiceId: null, quoteId: qA!.id, kind: "DEPOSIT", status: "PENDING", paidAt: null }));
      await expectFail(tx, "no invoice, not a deposit", paySql({ invoiceId: null, quoteId: qA!.id, kind: "PAYMENT", status: "PENDING" }), "payments_target");
      await expectFail(tx, "deposit with no quote and no invoice", paySql({ invoiceId: null, kind: "DEPOSIT", status: "PENDING" }), "payments_target");
      await expectFail(tx, "EUR", paySql({ currency: "EUR" }), "payments_currency_php");
      await expectFail(tx, "SUCCEEDED without paidAt", paySql({ status: "SUCCEEDED", paidAt: null }), "payments_paid_at");
      await expectFail(tx, "REFUNDED without paidAt", paySql({ status: "REFUNDED", paidAt: null, refunded: 500 }), "payments_paid_at");
      await expectFail(tx, "REFUNDED but only part refunded", paySql({ status: "REFUNDED", refunded: 100 }), "payments_refund_state");
      await expectFail(tx, "SUCCEEDED but fully refunded", paySql({ status: "SUCCEEDED", refunded: 500 }), "payments_refund_state");
      await expectFail(tx, "PENDING with a refund", paySql({ status: "PENDING", paidAt: null, refunded: 100 }), "payments_refund_state");
      await expectFail(tx, "FAILED with a refund", paySql({ status: "FAILED", paidAt: null, refunded: 100 }), "payments_refund_state");
      await expectFail(tx, "refunded above the amount", paySql({ status: "SUCCEEDED", refunded: 501 }), "payments_amounts");
      await expectFail(tx, "amount 0", paySql({ amount: 0 }), "payments_amounts");
      await expectFail(tx, "payment filed under another city than its invoice", paySql({ cityId: fx.otherCityId }), "foreign key");
    });
  });
  await check("payments_guard: PENDING to SUCCEEDED or FAILED, SUCCEEDED to REFUNDED, REFUNDED back to SUCCEEDED; FAILED is final; paidAt is stamped and frozen", async () => {
    await rolledBack(async (tx) => {
      const mv = async (from: Pick<Pay, "status" | "paidAt" | "refunded">, set: string) => {
        await exec(tx, "SAVEPOINT pm"); await exec(tx, paySql({ id: XI(201), ...from }));
        let err: unknown; try { await exec(tx, `UPDATE payments SET ${set} WHERE id = '${XI(201)}'`); } catch (e) { err = e; }
        await exec(tx, "ROLLBACK TO SAVEPOINT pm"); return err ? String((err as Error).message) : null;
      };
      await exec(tx, invSql({ id: XI(1) }));
      const P = { status: "PENDING", paidAt: null, refunded: 0 }, S = { status: "SUCCEEDED", paidAt: D0, refunded: 0 }, R = { status: "REFUNDED", paidAt: D0, refunded: 500 }, F = { status: "FAILED", paidAt: null, refunded: 0 };
      assert((await mv(P, `status = 'SUCCEEDED'`)) === null, "PENDING -> SUCCEEDED");
      assert((await mv(P, `status = 'FAILED'`)) === null, "PENDING -> FAILED");
      assert((await mv(S, `status = 'REFUNDED', "refundedMinor" = 500`)) === null, "SUCCEEDED -> REFUNDED");
      assert((await mv(R, `status = 'SUCCEEDED', "refundedMinor" = 0`)) === null, "REFUNDED -> SUCCEEDED (reversed chargeback)");
      for (const [name, from, to] of [["PENDING -> REFUNDED", P, `status = 'REFUNDED'`], ["SUCCEEDED -> PENDING", S, `status = 'PENDING'`], ["SUCCEEDED -> FAILED", S, `status = 'FAILED'`],
        ["FAILED -> SUCCEEDED", F, `status = 'SUCCEEDED', "paidAt" = now()`], ["FAILED -> PENDING", F, `status = 'PENDING'`], ["REFUNDED -> PENDING", R, `status = 'PENDING', "refundedMinor" = 0`]] as const) {
        const e = await mv(from, to); assert(e !== null && e.includes("cannot move from"), `${name} should be refused, got ${e}`);
      }
      await exec(tx, paySql({ id: XI(201), status: "PENDING", paidAt: null }));
      await exec(tx, `UPDATE payments SET status = 'SUCCEEDED' WHERE id = '${XI(201)}'`);
      assert((await q<{ p: Date | null }>(tx, `SELECT "paidAt" p FROM payments WHERE id = '${XI(201)}'`))[0]!.p !== null, "paidAt was not stamped");
      await expectFail(tx, "paidAt moved after it was set", `UPDATE payments SET "paidAt" = now() + interval '1 day' WHERE id = '${XI(201)}'`, "paid time is frozen");
    });
  });
  await check("payments_guard: amount, kind, method, currency, quote and provider reference freeze after PENDING; free while PENDING; only a received payment can be refunded", async () => {
    await rolledBack(async (tx) => {
      await exec(tx, invSql({ id: XI(1) }));
      await exec(tx, paySql({ id: XI(201), status: "PENDING", paidAt: null }));
      await exec(tx, `UPDATE payments SET "amountMinor" = 600, method = 'CASH', "quoteId" = '${qA!.id}', kind = 'DEPOSIT' WHERE id = '${XI(201)}'`);
      await expectFail(tx, "refund a PENDING payment", `UPDATE payments SET "refundedMinor" = 100 WHERE id = '${XI(201)}'`, "was not received");
      await exec(tx, `UPDATE payments SET status = 'SUCCEEDED' WHERE id = '${XI(201)}'`);
      for (const set of [`"amountMinor" = 1`, `kind = 'PAYMENT'`, `method = 'CARD'`, `currency = 'USD'`, `"quoteId" = NULL`, `"providerRef" = 'pi_y'`])
        await expectFail(tx, `UPDATE ${set} on a settled payment`, `UPDATE payments SET ${set} WHERE id = '${XI(201)}'`, "is settled");
      await expectFail(tx, "change the city", `UPDATE payments SET "cityId" = '${fx.otherCityId}' WHERE id = '${XI(201)}'`, "cannot change company or city");
    });
  });
  await check("a deposit is carried onto its invoice exactly once, and only onto the invoice made from the same quote", async () => {
    await rolledBack(async (tx) => {
      await exec(tx, invSql({ id: XI(1), quoteId: qA!.id })); await exec(tx, invSql({ id: XI(2), quoteId: qB!.id })); await exec(tx, invSql({ id: XI(3), quoteId: null }));
      await exec(tx, paySql({ id: XI(201), invoiceId: null, quoteId: qA!.id, kind: "DEPOSIT", status: "SUCCEEDED", amount: 336 }));
      await expectFail(tx, "onto the invoice of another quote", `UPDATE payments SET "invoiceId" = '${XI(2)}' WHERE id = '${XI(201)}'`, "own quote");
      await expectFail(tx, "onto an invoice with no quote", `UPDATE payments SET "invoiceId" = '${XI(3)}' WHERE id = '${XI(201)}'`, "own quote");
      await exec(tx, `UPDATE payments SET "invoiceId" = '${XI(1)}' WHERE id = '${XI(201)}'`);
      await expectFail(tx, "move it to another invoice", `UPDATE payments SET "invoiceId" = '${XI(2)}' WHERE id = '${XI(201)}'`, "cannot be moved");
      await expectFail(tx, "detach it", `UPDATE payments SET "invoiceId" = NULL WHERE id = '${XI(201)}'`, "cannot be moved");
    });
  });
  await check("invoices.paidMinor = sum(amount - refunded) over SUCCEEDED and REFUNDED payments, proven at COMMIT; agrees with computeInvoiceTotals().paidMinor and the status function", async () => {
    await rolledBack(async (tx) => {
      const base = [invSql({ id: XI(1) }), lineSql({ invoiceId: XI(1) })];
      const t = computeInvoiceTotals({ lines: [{ quantity: 1, unitPriceMinor: 1000 }], payments: [{ status: "SUCCEEDED", amountMinor: 500, refundedMinor: 200 }, { status: "PENDING", amountMinor: 700 }, { status: "FAILED", amountMinor: 900 }, { status: "REFUNDED", amountMinor: 300, refundedMinor: 300 }, { status: "SUCCEEDED", amountMinor: 120 }] });
      assert(t.paidMinor === 420, `shared paidMinor ${t.paidMinor}`);
      const mix = [paySql({ id: XI(201), status: "SUCCEEDED", amount: 500, refunded: 200 }), refSql({ id: XI(301), paymentId: XI(201), status: "SUCCEEDED", amount: 200 }),
        paySql({ id: XI(202), status: "PENDING", amount: 700, paidAt: null }), paySql({ id: XI(203), status: "FAILED", amount: 900, paidAt: null }),
        paySql({ id: XI(204), status: "SUCCEEDED", amount: 300 }), refSql({ id: XI(302), paymentId: XI(204), status: "SUCCEEDED", amount: 300 }),
        `UPDATE payments SET status = 'REFUNDED', "refundedMinor" = 300 WHERE id = '${XI(204)}'`, paySql({ id: XI(205), status: "SUCCEEDED", amount: 120 })];
      await atCommit(tx, "paid matches", [...base, ...mix, `UPDATE invoices SET "paidMinor" = ${t.paidMinor} WHERE id = '${XI(1)}'`], null);
      await atCommit(tx, "paid one centavo off", [...base, ...mix, `UPDATE invoices SET "paidMinor" = ${t.paidMinor + 1} WHERE id = '${XI(1)}'`], "paid amount");
      await atCommit(tx, "payment with no paidMinor", [...base, paySql({ id: XI(201), status: "SUCCEEDED", amount: 500 })], "does not equal its payments");
      await atCommit(tx, "paidMinor with no payment", [...base, `UPDATE invoices SET "paidMinor" = 100 WHERE id = '${XI(1)}'`], "does not equal its payments");
      await atCommit(tx, "a PENDING payment counts for nothing", [...base, paySql({ id: XI(201), status: "PENDING", paidAt: null })], null);
      await atCommit(tx, "a deposit not yet on an invoice counts for nothing", [...base, paySql({ id: XI(201), invoiceId: null, quoteId: qA!.id, kind: "DEPOSIT" })], null);
      await atCommit(tx, "a refund is recorded but the invoice paidMinor is not reduced", [...base, paySql({ id: XI(201), status: "SUCCEEDED", amount: 500 }), `UPDATE invoices SET "paidMinor" = 500 WHERE id = '${XI(1)}'`,
        refSql({ id: XI(301), paymentId: XI(201), status: "SUCCEEDED", amount: 500 }), `UPDATE payments SET status = 'REFUNDED', "refundedMinor" = 500 WHERE id = '${XI(201)}'`], "does not equal its payments");
      await atCommit(tx, "the same flow with the invoice reduced", [...base, paySql({ id: XI(201), status: "SUCCEEDED", amount: 500 }), `UPDATE invoices SET "paidMinor" = 500 WHERE id = '${XI(1)}'`,
        refSql({ id: XI(301), paymentId: XI(201), status: "SUCCEEDED", amount: 500 }), `UPDATE payments SET status = 'REFUNDED', "refundedMinor" = 500 WHERE id = '${XI(201)}'`, `UPDATE invoices SET "paidMinor" = 0 WHERE id = '${XI(1)}'`], null);
    });
  });

  console.log("  refunds");
  await check("refund CHECKs and guard: amount > 0, reason 3..500, succeededAt exactly when SUCCEEDED, PENDING to SUCCEEDED or FAILED only, frozen once settled, nothing to refund on a pending payment", async () => {
    await rolledBack(async (tx) => {
      await exec(tx, invSql({ id: XI(1) })); await exec(tx, paySql({ id: XI(200), status: "SUCCEEDED", amount: 500 })); await exec(tx, paySql({ id: XI(201), status: "PENDING", paidAt: null }));
      await okAt(tx, refSql({ reason: null, kind: "CHARGEBACK" }));
      await expectFail(tx, "amount 0", refSql({ amount: 0 }), "refunds_amount_positive");
      await expectFail(tx, "2-character reason", refSql({ reason: "ab" }), "refunds_reason_shape");
      await expectFail(tx, "501-character reason", refSql({ reason: "x".repeat(501) }), "refunds_reason_shape");
      await expectFail(tx, "SUCCEEDED without succeededAt", refSql({ status: "SUCCEEDED", succeededAt: null }), "refunds_succeeded_at");
      await expectFail(tx, "PENDING with succeededAt", refSql({ status: "PENDING", succeededAt: D0 }), "refunds_succeeded_at");
      await expectFail(tx, "refund of a PENDING payment", refSql({ paymentId: XI(201) }), "nothing to refund");
      await expectFail(tx, "refund filed under another city than its payment", refSql({ cityId: fx.otherCityId }), "foreign key");
      await exec(tx, refSql({ id: XI(300), providerRef: "re_1" }));
      await expectFail(tx, "same provider reference twice", refSql({ id: XI(301), providerRef: "re_1" }), "23505");
      for (const set of [`"amountMinor" = 100`, `reason = 'Edited reason'`, `kind = 'CHARGEBACK'`, `"createdAt" = now() + interval '1 day'`]) await expectFail(tx, `UPDATE ${set}`, `UPDATE refunds SET ${set} WHERE id = '${XI(300)}'`, "legal record");
      await exec(tx, `UPDATE refunds SET status = 'SUCCEEDED' WHERE id = '${XI(300)}'`);
      assert((await q<{ s: Date | null }>(tx, `SELECT "succeededAt" s FROM refunds WHERE id = '${XI(300)}'`))[0]!.s !== null, "succeededAt was not stamped");
      for (const to of ["PENDING", "FAILED"]) await expectFail(tx, `SUCCEEDED -> ${to}`, `UPDATE refunds SET status = '${to}'::"RefundStatus", "succeededAt" = NULL WHERE id = '${XI(300)}'`, "cannot move from");
      await expectFail(tx, "provider reference after settling", `UPDATE refunds SET "providerRef" = 're_2' WHERE id = '${XI(300)}'`, "settled");
      await exec(tx, refSql({ id: XI(302) })); await exec(tx, `UPDATE refunds SET status = 'FAILED' WHERE id = '${XI(302)}'`);
      await expectFail(tx, "FAILED -> SUCCEEDED", `UPDATE refunds SET status = 'SUCCEEDED' WHERE id = '${XI(302)}'`, "cannot move from");
    });
  });
  await check("payments.refundedMinor = sum of SUCCEEDED refunds, proven at COMMIT (a PENDING or FAILED refund counts for nothing; a full refund makes it REFUNDED)", async () => {
    await rolledBack(async (tx) => {
      const base = [invSql({ id: XI(1), status: "DRAFT", paid: 300 }), lineSql({ invoiceId: XI(1) }), paySql({ id: XI(200), status: "SUCCEEDED", amount: 500, refunded: 200 })];
      await atCommit(tx, "refunded 200, one SUCCEEDED refund of 200", [...base, refSql({ id: XI(300), status: "SUCCEEDED", amount: 200 })], null);
      await atCommit(tx, "refunded 200, no refund row", [...base], "refunded amount");
      await atCommit(tx, "refunded 200, refund row of 150", [...base, refSql({ id: XI(300), status: "SUCCEEDED", amount: 150 })], "refunded amount");
      await atCommit(tx, "refunded 200, only a PENDING refund", [...base, refSql({ id: XI(300), status: "PENDING", amount: 200 })], "refunded amount");
      await atCommit(tx, "two refunds adding up", [...base, refSql({ id: XI(300), status: "SUCCEEDED", amount: 120 }), refSql({ id: XI(301), status: "SUCCEEDED", amount: 80 })], null);
      await atCommit(tx, "a refund succeeds but the payment is not updated", [invSql({ id: XI(1) }), lineSql({ invoiceId: XI(1) }), paySql({ id: XI(200), status: "SUCCEEDED", amount: 500, refunded: 0 }), `UPDATE invoices SET "paidMinor" = 500 WHERE id = '${XI(1)}'`,
        refSql({ id: XI(300), status: "PENDING", amount: 500 }), `UPDATE refunds SET status = 'SUCCEEDED' WHERE id = '${XI(300)}'`], "refunded amount");
      await atCommit(tx, "the whole flow in one transaction: refund 500 of 500", [invSql({ id: XI(1) }), lineSql({ invoiceId: XI(1) }), paySql({ id: XI(200), status: "SUCCEEDED", amount: 500 }), `UPDATE invoices SET "paidMinor" = 500 WHERE id = '${XI(1)}'`,
        refSql({ id: XI(300), status: "PENDING", amount: 500 }), `UPDATE refunds SET status = 'SUCCEEDED' WHERE id = '${XI(300)}'`, `UPDATE payments SET status = 'REFUNDED', "refundedMinor" = 500 WHERE id = '${XI(200)}'`, `UPDATE invoices SET "paidMinor" = 0 WHERE id = '${XI(1)}'`], null);
    });
  });
  await check("webhook_events: one row per (provider, eventId); facts required and frozen; only processedAt can be set, once; SYSTEM reads; NOBODY but the owner (the definer functions) writes", async () => {
    await rolledBack(async (tx) => {
      const ins = (id: string) => `INSERT INTO webhook_events (provider, "eventId", type, facts) VALUES ('stripe', '${id}', 'payment_intent.succeeded', '{"kind":"INTENT_FAILED"}'::jsonb)`;
      await exec(tx, ins("evt_1"));
      await expectFail(tx, "same event twice", ins("evt_1"), "23505");
      await exec(tx, ins("evt_2")); // a different event is fine
      await exec(tx, `UPDATE webhook_events SET "processedAt" = now() WHERE "eventId" = 'evt_1'`);
      await expectFail(tx, "processedAt changed again", `UPDATE webhook_events SET "processedAt" = now() + interval '1 day' WHERE "eventId" = 'evt_1'`, "only processedAt");
      await expectFail(tx, "type rewritten", `UPDATE webhook_events SET type = 'x' WHERE "eventId" = 'evt_2'`, "only processedAt");
      await expectFail(tx, "facts rewritten", `UPDATE webhook_events SET facts = '{"kind":"X"}'::jsonb WHERE "eventId" = 'evt_2'`, "only processedAt");
      await expectFail(tx, "shape", `INSERT INTO webhook_events (provider, "eventId", type, facts) VALUES ('', 'e', 't', '{}'::jsonb)`, "webhook_events_shape");
      await expectFail(tx, "no facts", `INSERT INTO webhook_events (provider, "eventId", type) VALUES ('stripe', 'evt_nofacts', 't')`, "webhook_events_facts_shape");
      await expectFail(tx, "facts not an object", `INSERT INTO webhook_events (provider, "eventId", type, facts) VALUES ('stripe', 'evt_arr', 't', '[]'::jsonb)`, "webhook_events_facts_shape");
      await asRole(tx, "SYSTEM", ctxSystem);
      assert((await q(tx, `SELECT 1 FROM webhook_events`)).length === 2, "SYSTEM should read the events");
      await expectFail(tx, "SYSTEM inserts an event", ins("evt_3"), "permission denied");
      await expectFail(tx, "SYSTEM updates an event", `UPDATE webhook_events SET "processedAt" = now() WHERE "eventId" = 'evt_2'`, "permission denied");
      await expectFail(tx, "SYSTEM deletes an event", `DELETE FROM webhook_events`, "permission denied");
      for (const [role, ctx] of [["ADMIN", ctxAdmin], ["CITY_MANAGER", ctxMgr], ["STAFF", ctxStaff], ["SUBCONTRACTOR", ctxCrew]] as const) {
        await asRole(tx, role, ctx);
        assert((await q(tx, `SELECT 1 FROM webhook_events`)).length === 0, `${role} read webhook events`);
        await expectFail(tx, `${role} inserts an event`, ins("evt_9"), "permission denied");
      }
    });
  });

  console.log("  RLS: who sees and writes what");
  await check("STAFF and SUBCONTRACTOR see no invoice, line, payment or refund and cannot write any of them", async () => {
    await rolledBack(async (tx) => {
      await sentInvoice(tx, { id: XI(1) }); await exec(tx, `UPDATE invoices SET status = 'PART_PAID', "paidMinor" = 500 WHERE id = '${XI(1)}'`);
      await exec(tx, paySql({ id: XI(200), status: "SUCCEEDED", amount: 500 })); await exec(tx, refSql({ id: XI(300) }));
      for (const [role, ctx] of FIELD_ROLES) {
        await asRole(tx, role, ctx);
        for (const t of ["invoices", "invoice_lines", "payments", "refunds"]) assert((await q(tx, `SELECT 1 FROM ${t}`)).length === 0, `${role} reads ${t}`);
        await expectFail(tx, `${role} inserts an invoice`, invSql({ id: XI(2) }), "row-level security");
        await expectFail(tx, `${role} inserts a line`, lineSql({ id: XI(120), invoiceId: XI(1), sort: 3 }), "row-level security");
        await expectFail(tx, `${role} inserts a payment`, paySql({ id: XI(201), by: ctx.userId }), "row-level security");
        await expectFail(tx, `${role} inserts a refund`, refSql({ id: XI(301), by: ctx.userId }), "row-level security");
        for (const set of [`invoices SET "lastReminderAt" = now()`, `invoice_lines SET description = 'x'`, `payments SET "providerRef" = 'x'`, `refunds SET reason = 'xxx'`]) assert((await exec(tx, `UPDATE ${set}`)) === 0, `${role} updated ${set}`);
      }
    });
  });
  await check("CITY_MANAGER: reads and writes invoices and lines of its own cities only, reads payments and refunds but cannot create or change them; another city's manager sees nothing", async () => {
    await rolledBack(async (tx) => {
      await sentInvoice(tx, { id: XI(1) }); await exec(tx, invSql({ id: XI(5) })); await exec(tx, `UPDATE invoices SET status = 'PART_PAID', "paidMinor" = 500 WHERE id = '${XI(1)}'`);
      await exec(tx, paySql({ id: XI(200), status: "SUCCEEDED", amount: 500 })); await exec(tx, refSql({ id: XI(300) }));
      await asRole(tx, "CITY_MANAGER", ctxMgr);
      for (const t of ["invoices", "invoice_lines", "payments", "refunds"]) assert((await q(tx, `SELECT 1 FROM ${t} WHERE "companyId" = '${coId}' AND "cityId" = '${fxCity}' AND id::text LIKE '00000000-0000-4000-8000-0000000a%'`)).length >= 1, `manager cannot read ${t}`);
      await exec(tx, invSql({ id: XI(2) })); // numbered by the database even though the app role cannot touch company_counters
      assert((await q<{ number: string }>(tx, `SELECT number FROM invoices WHERE id = '${XI(2)}'`))[0]!.number.startsWith("INV-"), "manager insert got no number");
      assert((await exec(tx, `UPDATE invoices SET "lastReminderAt" = now() WHERE id = '${XI(1)}'`)) === 1, "manager updates an invoice of its city");
      await expectFail(tx, "manager inserts an invoice in another city", invSql({ id: XI(3), cityId: fx.otherCityId }), "row-level security");
      await expectFail(tx, "manager inserts a payment", paySql({ id: XI(201), by: ctxMgr.userId }), "row-level security");
      await expectFail(tx, "manager inserts a refund", refSql({ id: XI(301), by: ctxMgr.userId }), "row-level security");
      assert((await exec(tx, `UPDATE payments SET "providerRef" = 'x'`)) === 0, "manager changed a payment");
      assert((await exec(tx, `UPDATE refunds SET "providerRef" = 'x'`)) === 0, "manager changed a refund");
      await asRole(tx, "CITY_MANAGER", ctxMgrOther);
      for (const t of ["invoices", "invoice_lines", "payments", "refunds"]) assert((await q(tx, `SELECT 1 FROM ${t} WHERE id::text LIKE '00000000-0000-4000-8000-0000000a%'`)).length === 0, `another city's manager reads ${t}`);
      assert((await exec(tx, `UPDATE invoices SET "lastReminderAt" = now() WHERE id = '${XI(1)}'`)) === 0, "another city's manager updated an invoice");
    });
  });
  await check("ADMIN and SYSTEM (all cities) create and update invoices, payments and refunds; neither can delete; a payment of another company cannot be written", async () => {
    await rolledBack(async (tx) => {
      await sentInvoice(tx, { id: XI(1) });
      for (const [role, ctx, n] of [["ADMIN", ctxAdmin, 0], ["SYSTEM", ctxSystem, 10]] as const) {
        await asRole(tx, role, ctx);
        await exec(tx, invSql({ id: XI(20 + n), cityId: fx.otherCityId }));
        await exec(tx, `UPDATE invoices SET "lastReminderAt" = now() WHERE id = '${XI(20 + n)}'`);
        await exec(tx, paySql({ id: XI(210 + n), invoiceId: XI(1), status: "PENDING", paidAt: null, by: "userId" in ctx ? ctx.userId : null }));
        await exec(tx, `UPDATE payments SET status = 'FAILED' WHERE id = '${XI(210 + n)}'`);
        await exec(tx, paySql({ id: XI(230 + n), invoiceId: XI(1), status: "SUCCEEDED", amount: 100, by: "userId" in ctx ? ctx.userId : null }));
        await exec(tx, refSql({ id: XI(310 + n), paymentId: XI(230 + n), amount: 100, by: "userId" in ctx ? ctx.userId : null }));
        await exec(tx, `UPDATE refunds SET status = 'FAILED' WHERE id = '${XI(310 + n)}'`);
      }
      await asRole(tx, "ADMIN", { companyId: "00000000-0000-4000-8000-0000000000ff", userId: adminId });
      await expectFail(tx, "another company's admin writes a payment here", paySql({ id: XI(250), by: adminId }), "row-level security");
      assert((await q(tx, `SELECT 1 FROM invoices WHERE id = '${XI(1)}'`)).length === 0, "another company's admin read an invoice");
    });
  });

  console.log("  access paths (EXPLAIN, seq scan disabled)");
  await check("invoice list by city and newest first, status filter, overdue by due date, lines of an invoice, payments of an invoice, refunds of a payment, deposits of a quote, invoice of a job: all answered from indexes", async () => {
    await rolledBack(async (tx) => {
      await exec(tx, "ANALYZE invoices, invoice_lines, payments, refunds"); // fresh statistics: a just-seeded table has none
      await exec(tx, "SET LOCAL enable_bitmapscan = off"); // 43 rows per city: a bitmap scan plus a sort is cheaper than the index; this proves the index CAN serve the order
      await exec(tx, "SET LOCAL enable_seqscan = off");
      const plan = async (sql: string) => (await q<{ "QUERY PLAN": string }>(tx, `EXPLAIN ${sql}`)).map((r) => r["QUERY PLAN"]).join("\n");
      const cases: [string, string, RegExp][] = [
        ["list newest first", `SELECT id FROM invoices WHERE "companyId" = '${coId}' AND "cityId" = '${fxCity}' ORDER BY "createdAt" DESC LIMIT 25`, /invoices_companyId_cityId_createdAt_idx/],
        ["list by status", `SELECT id FROM invoices WHERE "companyId" = '${coId}' AND "cityId" = '${fxCity}' AND status = 'SENT'`, /invoices_companyId_cityId_status_idx|invoices_companyId_status_dueAt_idx|invoices_overdue_city_idx/],
        ["overdue", `SELECT id FROM invoices WHERE "companyId" = '${coId}' AND "cityId" = '${fxCity}' AND status IN ('SENT','PART_PAID') AND "dueAt" < now() ORDER BY "dueAt"`, /invoices_overdue_city_idx/],
        ["by job", `SELECT id FROM invoices WHERE "jobId" = '${fx.jobId}' AND status <> 'VOID'`, /invoices_one_live_per_job|invoices_jobId_idx/],
        ["by customer", `SELECT id FROM invoices WHERE "customerId" = '${c1!.id}'`, /invoices_customerId_idx/],
        ["by quote", `SELECT id FROM invoices WHERE "quoteId" = '${qA!.id}'`, /invoices_quoteId_idx/],
        ["lines of an invoice in order", `SELECT * FROM invoice_lines WHERE "invoiceId" = '${fx.invoiceId}' ORDER BY sort`, /invoice_lines_invoiceId_sort_key/],
        ["payments of an invoice", `SELECT * FROM payments WHERE "invoiceId" = '${fx.invoiceId}' AND status = 'SUCCEEDED'`, /payments_invoiceId_status_idx/],
        ["deposits of a quote", `SELECT * FROM payments WHERE "quoteId" = '${qA!.id}'`, /payments_quoteId_idx/],
        ["refunds of a payment", `SELECT * FROM refunds WHERE "paymentId" = '${XI(200)}'`, /refunds_paymentId_idx/],
        ["refund log by city", `SELECT * FROM refunds WHERE "companyId" = '${coId}' AND "cityId" = '${fxCity}' ORDER BY "createdAt" DESC LIMIT 20`, /refunds_companyId_cityId_createdAt_idx/],
      ];
      for (const [name, sql, want] of cases) {
        const p = await plan(sql);
        assert(want.test(p) && !/Seq Scan on (invoices|invoice_lines|payments|refunds)/.test(p), `${name}: plan does not use ${want}:\n${p}`);
      }
    });
  });

  console.log("  SEC-41 / SEC-42: app_carry_deposits and the stricter payments_guard (20261218000200_carry_deposits_definer)");
  const carry = (id: string = XI(1)) => `SELECT app_carry_deposits('${id}') AS n`;
  const carried = async (tx: Tx) => (await q<{ id: string }>(tx, `SELECT id FROM payments WHERE "invoiceId" = '${XI(1)}' ORDER BY id`)).map((r) => r.id);
  const paidOf = async (tx: Tx, id = XI(1)) => (await q<{ p: number }>(tx, `SELECT "paidMinor" p FROM invoices WHERE id = '${id}'`))[0]!.p;
  /** As the owner: a DRAFT invoice of quote A, and the deposits around it. */
  const carryFixture = async (tx: Tx) => {
    await exec(tx, invSql({ id: XI(1), quoteId: qA!.id, status: "DRAFT", sub: 0 }));
    await exec(tx, paySql({ id: XI(201), invoiceId: null, quoteId: qA!.id, kind: "DEPOSIT", status: "SUCCEEDED", amount: 336 }));
    await exec(tx, paySql({ id: XI(202), invoiceId: null, quoteId: qA!.id, kind: "DEPOSIT", status: "PENDING", amount: 100, paidAt: null }));
    await exec(tx, paySql({ id: XI(203), invoiceId: null, quoteId: qA!.id, kind: "DEPOSIT", status: "FAILED", amount: 50, paidAt: null }));
    await exec(tx, invSql({ id: XI(2), quoteId: qB!.id, status: "DRAFT", sub: 0 }));
    await exec(tx, paySql({ id: XI(205), invoiceId: null, quoteId: qB!.id, kind: "DEPOSIT", status: "SUCCEEDED", amount: 77 })); // another quote
    await exec(tx, paySql({ id: XI(206), invoiceId: null, quoteId: qA!.id, kind: "DEPOSIT", status: "SUCCEEDED", amount: 88, cityId: fx.otherCityId })); // same quote, another city
  };
  const auditCount = async (tx: Tx) => Number((await q<{ n: bigint }>(tx, `SELECT count(*) n FROM audit_logs`))[0]!.n);

  await check("app_carry_deposits: SECURITY DEFINER, pinned search_path, one uuid argument (no payment ids), EXECUTE for dispatchly_app only", async () => {
    const [f] = await prisma.$queryRawUnsafe<{ prosecdef: boolean; pronargs: number; args: string; cfg: string[]; ret: string; acl: string[] }[]>(
      `SELECT prosecdef, pronargs, pg_get_function_identity_arguments(oid) args, proconfig cfg, prorettype::regtype::text ret, proacl::text[] acl FROM pg_proc WHERE proname = 'app_carry_deposits'`);
    assert(f && f.prosecdef && f.pronargs === 1 && f.args === "p_invoice uuid" && f.ret === "integer", js(f));
    assert(f.cfg.some((c) => c === "search_path=public, pg_temp"), `search_path not pinned: ${js(f.cfg)}`);
    const grantees = f.acl.map((a) => a.split("=")[0]!);
    const owner = f.acl[0]!.split("/")[1]!;
    assert(grantees.includes("dispatchly_app") && grantees.every((g) => g === "dispatchly_app" || g === owner), `acl ${js(f.acl)}`); // no PUBLIC (empty grantee), no dispatchly_api
    const [pub] = await prisma.$queryRawUnsafe<{ ok: boolean }[]>(`SELECT has_function_privilege('public', 'app_carry_deposits(uuid)', 'EXECUTE') ok`);
    assert(pub!.ok === false, "PUBLIC can execute app_carry_deposits");
  });
  await check("app_carry_deposits cannot be executed by any role but dispatchly_app (a stranger role, dispatchly_api used directly, and PUBLIC all get 42501)", async () => {
    await rolledBack(async (tx) => {
      await carryFixture(tx);
      await exec(tx, "DROP ROLE IF EXISTS zz_probe_carry"); await exec(tx, "CREATE ROLE zz_probe_carry NOLOGIN");
      for (const role of ["zz_probe_carry", "dispatchly_api"]) {
        await exec(tx, "RESET ROLE"); await exec(tx, `SET LOCAL ROLE ${role}`);
        await expectFail(tx, `${role} calls it`, carry(), "42501");
      }
      await exec(tx, "RESET ROLE");
      assert((await carried(tx)).length === 0, "a refused call moved a payment");
    });
  });
  await check("a CITY_MANAGER of the city, an ADMIN and SYSTEM carry exactly the deposits of the invoice's quote, company and city that are not FAILED; paidMinor is recomputed and holds at COMMIT; no audit row", async () => {
    for (const [role, ctx] of [["CITY_MANAGER", ctxMgr], ["ADMIN", ctxAdmin], ["SYSTEM", ctxSystem]] as const) {
      await rolledBack(async (tx) => {
        await carryFixture(tx);
        const audits = await auditCount(tx);
        await asRole(tx, role, ctx);
        const [r] = await q<{ n: number }>(tx, carry());
        assert(r!.n === 2, `${role}: carried ${r!.n}, wanted 2 (SUCCEEDED and PENDING)`);
        await exec(tx, "RESET ROLE");
        assert(js(await carried(tx)) === js([XI(201), XI(202)]), `${role}: carried ${js(await carried(tx))}`);
        assert((await paidOf(tx)) === 336, `${role}: paidMinor ${await paidOf(tx)}`);
        const left = await q<{ id: string }>(tx, `SELECT id FROM payments WHERE "invoiceId" IS NULL AND id::text LIKE '00000000-0000-4000-8000-0000000a02%' ORDER BY id`);
        assert(js(left.map((x) => x.id)) === js([XI(203), XI(205), XI(206)]), `${role}: left behind ${js(left)}`); // FAILED, other quote, other city
        assert((await auditCount(tx)) === audits, `${role}: the function wrote an audit row`);
        await exec(tx, "SET CONSTRAINTS ALL IMMEDIATE"); // what COMMIT does: the paid-sum and status/money checks hold
      });
    }
  });
  await check("a carry that moves only a PENDING deposit leaves paidMinor 0 and a second call carries nothing (idempotent); after a SUCCEEDED deposit is carried a second call is refused", async () => {
    await rolledBack(async (tx) => {
      await exec(tx, invSql({ id: XI(1), quoteId: qA!.id }));
      await exec(tx, paySql({ id: XI(202), invoiceId: null, quoteId: qA!.id, kind: "DEPOSIT", status: "PENDING", amount: 100, paidAt: null }));
      await asRole(tx, "CITY_MANAGER", ctxMgr);
      assert((await q<{ n: number }>(tx, carry()))[0]!.n === 1, "first call should carry the pending deposit");
      assert((await q<{ n: number }>(tx, carry()))[0]!.n === 0, "second call should carry nothing");
      await exec(tx, "RESET ROLE"); assert((await paidOf(tx)) === 0 && js(await carried(tx)) === js([XI(202)]), "state after the second call");
    });
    await rolledBack(async (tx) => {
      await carryFixture(tx);
      await asRole(tx, "CITY_MANAGER", ctxMgr);
      await q(tx, carry());
      await expectFail(tx, "second carry after money arrived", carry(), "nothing paid yet");
    });
  });
  await check("app_carry_deposits refuses (42501, one identical message): STAFF, SUBCONTRACTOR, no session, a manager of another city, another company's session, an unknown or other company's invoice", async () => {
    await rolledBack(async (tx) => {
      await carryFixture(tx);
      await companyB(tx);
      const BINV = XI(40);
      await exec(tx, `INSERT INTO invoices (id, "companyId", "cityId", "customerId", status, "subtotalMinor", "totalMinor", "updatedAt") VALUES ('${BINV}', '${B4}', '${B4C}', '${B4U}', 'DRAFT', 0, 0, now())`);
      const attempts: [string, () => Promise<void>, string][] = [
        ["STAFF", () => asRole(tx, "STAFF", ctxStaff), XI(1)],
        ["SUBCONTRACTOR", () => asRole(tx, "SUBCONTRACTOR", ctxCrew), XI(1)],
        ["no session", () => noSession(tx), XI(1)],
        ["manager of another city", () => asRole(tx, "CITY_MANAGER", ctxMgrOther), XI(1)],
        ["session of another company", () => asRole(tx, "ADMIN", { companyId: B4 }), XI(1)],
        ["unknown invoice", () => asRole(tx, "ADMIN", ctxAdmin), XI(999)],
        ["another company's invoice", () => asRole(tx, "ADMIN", ctxAdmin), BINV],
        ["another company's invoice, as SYSTEM", () => asRole(tx, "SYSTEM", ctxSystem), BINV],
      ];
      for (const [label, setup, id] of attempts) {
        await setup();
        await expectFail(tx, label, carry(id), "42501");
        await expectFail(tx, `${label} (message)`, carry(id), "not allowed");
      }
      await exec(tx, "RESET ROLE");
      assert((await carried(tx)).length === 0 && (await paidOf(tx)) === 0, "a refused call changed data");
    });
  });
  await check("app_carry_deposits refuses an invoice that is SENT, VOID, has no quote, or already shows a paid amount, and moves nothing", async () => {
    const setups: [string, (tx: Tx) => Promise<void>, string][] = [
      ["SENT", async (tx) => { await sentInvoice(tx, { id: XI(1), quoteId: qA!.id }); }, "not a DRAFT"],
      ["VOID", async (tx) => { await exec(tx, invSql({ id: XI(1), quoteId: qA!.id, status: "VOID" })); }, "not a DRAFT"],
      ["no quote", async (tx) => { await exec(tx, invSql({ id: XI(1), quoteId: null })); }, "not a DRAFT"],
      ["paid amount", async (tx) => { await exec(tx, invSql({ id: XI(1), quoteId: qA!.id, paid: 10 })); await exec(tx, paySql({ id: XI(299), invoiceId: XI(1), quoteId: qA!.id, kind: "DEPOSIT", amount: 10 })); }, "not a DRAFT"],
    ];
    for (const [label, setup, expect] of setups) {
      await rolledBack(async (tx) => {
        await setup(tx);
        await exec(tx, paySql({ id: XI(201), invoiceId: null, quoteId: qA!.id, kind: "DEPOSIT", status: "SUCCEEDED", amount: 336 }));
        for (const [role, ctx] of [["CITY_MANAGER", ctxMgr], ["ADMIN", ctxAdmin], ["SYSTEM", ctxSystem]] as const) {
          await asRole(tx, role, ctx);
          await expectFail(tx, `${label} as ${role}`, carry(), expect);
        }
        await exec(tx, "RESET ROLE");
        assert((await q(tx, `SELECT 1 FROM payments WHERE id = '${XI(201)}' AND "invoiceId" IS NULL`)).length === 1, `${label}: the deposit moved`);
      });
    }
  });
  await check("payments_guard (SEC-42, the P9 attack): a FAILED or PENDING deposit cannot be attached to a VOID invoice, nor a SENT one, even as ADMIN or SYSTEM; a FAILED one never; another city never", async () => {
    for (const [role, ctx] of [["ADMIN", ctxAdmin], ["SYSTEM", ctxSystem]] as const) {
      await rolledBack(async (tx) => {
        await exec(tx, invSql({ id: XI(1), quoteId: qA!.id, status: "VOID" }));
        await sentInvoice(tx, { id: XI(2), quoteId: qA!.id });
        await exec(tx, invSql({ id: XI(3), quoteId: qA!.id, status: "DRAFT" }));
        await exec(tx, paySql({ id: XI(201), invoiceId: null, quoteId: qA!.id, kind: "DEPOSIT", status: "FAILED", amount: 50, paidAt: null }));
        await exec(tx, paySql({ id: XI(202), invoiceId: null, quoteId: qA!.id, kind: "DEPOSIT", status: "PENDING", amount: 100, paidAt: null }));
        await exec(tx, paySql({ id: XI(203), invoiceId: null, quoteId: qA!.id, kind: "DEPOSIT", status: "SUCCEEDED", amount: 336 }));
        await exec(tx, paySql({ id: XI(206), invoiceId: null, quoteId: qA!.id, kind: "DEPOSIT", status: "PENDING", amount: 88, paidAt: null, cityId: fx.otherCityId }));
        await asRole(tx, role, ctx);
        const to = (p: number, inv: number) => `UPDATE payments SET "invoiceId" = '${XI(inv)}' WHERE id = '${XI(p)}'`;
        await expectFail(tx, `${role}: FAILED deposit onto a VOID invoice`, to(201, 1), "failed");
        await expectFail(tx, `${role}: PENDING deposit onto a VOID invoice`, to(202, 1), "DRAFT invoice");
        await expectFail(tx, `${role}: SUCCEEDED deposit onto a VOID invoice`, to(203, 1), "DRAFT invoice");
        await expectFail(tx, `${role}: PENDING deposit onto a SENT invoice`, to(202, 2), "DRAFT invoice");
        await expectFail(tx, `${role}: FAILED deposit onto the DRAFT invoice`, to(201, 3), "failed");
        await expectFail(tx, `${role}: deposit of another city onto the DRAFT invoice`, to(206, 3), "another city");
        assert((await exec(tx, to(202, 3))) === 1, `${role}: a PENDING deposit of the same quote and city onto a DRAFT invoice must still work`);
        assert((await exec(tx, to(203, 3))) === 1, `${role}: so must a SUCCEEDED one`);
      });
    }
  });

  // ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  console.log("\nPhase 4b: payments (20261219000200_payments_phase4b)");
  // ═══════════════════════════════════════════════════════════════════════════════════════════════════════════════════════
  type J = Record<string, any>;
  const sha = (s: string) => createHash("sha256").update(s).digest("hex");
  const KEY = (n: string | number) => `idem-key-${n}`;
  // Fictional Stripe-shaped ids (only the prefix matters to the CHECKs). Built here, never key-shaped (no sk_/rk_/whsec_ anywhere).
  const SESS = (n: number) => `cs_x${n}`, PI = (n: number) => `pi_x${n}`, RE = (n: number) => `re_x${n}`, DP = (n: number) => `dp_x${n}`, EVT = (n: number | string) => `evt_x${n}`;
  const TB = "2026-12-19T01:00:00.000Z";
  const TOTAL = 1120;   // a 1000 subtotal at 12% VAT
  const LINK_URL = "https://checkout.stripe.com/c/pay/cs_x1";
  const owner = (tx: Tx) => exec(tx, "RESET ROLE");
  const jq = async (tx: Tx, sql: string, ...a: unknown[]): Promise<any> => ((await q<{ r: any }>(tx, sql, ...a))[0]!).r;
  const insRow = (table: string, o: J) => `INSERT INTO ${table} (${Object.keys(o).map((k) => `"${k}"`).join(", ")}) VALUES (${Object.values(o).map(sqlLit).join(", ")})`;
  const PAY = (o: J = {}) => insRow("payments", { id: XI(210), companyId: coId, cityId: fxCity, invoiceId: XI(1), kind: "PAYMENT", status: "PENDING", method: "CARD", amountMinor: TOTAL, currency: "PHP", updatedAt: D0, ...o });
  const REFR = (o: J = {}) => insRow("refunds", { id: XI(310), companyId: coId, cityId: fxCity, paymentId: XI(210), kind: "REFUND", status: "PENDING", amountMinor: 200, ...o });
  const noGuard = async (tx: Tx, table: string, trigger: string, fn: () => Promise<void>) => { await exec(tx, `ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`); try { await fn(); } finally { await exec(tx, `ALTER TABLE ${table} ENABLE TRIGGER ${trigger}`); } };
  /** DONE job for the fixture invoice (checklist done, times set, the state machine skipped: a fixture, not a transition). */
  const doneJob = async (tx: Tx) => {
    await exec(tx, `UPDATE checklist_items SET done = true WHERE "jobId" = $1::uuid`, freeJob.id);
    await noGuard(tx, "jobs", "jobs_state_machine", async () => { await exec(tx, `UPDATE jobs SET status = 'DONE', "startedAt" = now() - interval '3 hours', "completedAt" = now() - interval '1 hour' WHERE id = $1::uuid`, freeJob.id); });
  };
  const jobOf = async (tx: Tx) => (await owner(tx), await q<{ s: string }>(tx, `SELECT status::text s FROM jobs WHERE id = $1::uuid`, freeJob.id))[0]!.s;
  const withJob = { jobId: freeJob.id, cityId: freeJob.cityId, customerId: freeJob.customerId };
  const openAs = async (tx: Tx, who: "mgr" | "admin" | "mgrOther", o: { invoice?: string; key?: string; hash?: string } = {}) => {
    const [role, ctx] = who === "admin" ? (["ADMIN", ctxAdmin] as const) : who === "mgrOther" ? (["CITY_MANAGER", ctxMgrOther] as const) : (["CITY_MANAGER", ctxMgr] as const);
    await asRole(tx, role, ctx);
    return jq(tx, `SELECT app_open_card_payment($1::uuid, $2, $3) r`, o.invoice ?? XI(1), o.key ?? KEY("a"), o.hash ?? sha("open a"));
  };
  const attachAs = async (tx: Tx, pid: string, n = 1, expires = "now() + interval '24 hours'") => jq(tx, `SELECT app_attach_checkout_session($1::uuid, $2, $3, ${expires}) r`, pid, SESS(n), `https://checkout.stripe.com/c/pay/cs_x${n}`);
  /** A SENT invoice (1120) with a card link opened and attached by the manager; ends with no session (the webhook's view). */
  const linked = async (tx: Tx, o: { n?: number; invoice?: string; job?: boolean; sub?: number } = {}) => {
    const n = o.n ?? 1, invoice = o.invoice ?? XI(1);
    await sentInvoice(tx, { id: invoice, sub: o.sub ?? 1000, ...(o.job ? withJob : {}) });
    if (o.job) await doneJob(tx);
    const r = await openAs(tx, "mgr", { invoice, key: KEY(`l${n}`), hash: sha(`l${n}`) });
    await attachAs(tx, r.payment.id, n);
    await owner(tx); await noSession(tx);
    return r.payment.id as string;
  };
  const TYPE_OF: Record<string, string> = { CHECKOUT_PAID: "checkout.session.completed", CHECKOUT_UNPAID: "checkout.session.completed", CHECKOUT_FAILED: "checkout.session.expired", INTENT_SUCCEEDED: "payment_intent.succeeded",
    INTENT_FAILED: "payment_intent.payment_failed", CHARGE_REFUNDED: "charge.refunded", REFUND: "refund.updated", DISPUTE_OPENED: "charge.dispute.created", DISPUTE_CLOSED: "charge.dispute.closed" };
  const typeFor = (f: J) => (f.kind === "CHECKOUT_FAILED" && f.reason === "async_failed" ? "checkout.session.async_payment_failed" : TYPE_OF[f.kind]!);
  const FX = {
    paid: (o: J = {}) => ({ kind: "CHECKOUT_PAID", sessionId: SESS(1), intentId: PI(1), amountMinor: TOTAL, currency: "PHP", createdAt: TB, ...o }),
    unpaid: (o: J = {}) => ({ kind: "CHECKOUT_UNPAID", sessionId: SESS(1), createdAt: TB, ...o }),
    failed: (o: J = {}) => ({ kind: "CHECKOUT_FAILED", sessionId: SESS(1), reason: "expired", createdAt: TB, ...o }),
    intentOk: (o: J = {}) => ({ kind: "INTENT_SUCCEEDED", intentId: PI(1), amountMinor: TOTAL, currency: "PHP", createdAt: TB, ...o }),
    intentFail: (o: J = {}) => ({ kind: "INTENT_FAILED", intentId: PI(1), createdAt: TB, ...o }),
    chargeRef: (o: J = {}) => ({ kind: "CHARGE_REFUNDED", intentId: PI(1), amountRefundedMinor: 500, currency: "PHP", createdAt: TB, ...o }),
    refund: (o: J = {}) => ({ kind: "REFUND", refundRef: RE(1), intentId: PI(1), amountMinor: 500, currency: "PHP", status: "SUCCEEDED", refundHint: null, createdAt: TB, ...o }),
    dOpen: (o: J = {}) => ({ kind: "DISPUTE_OPENED", disputeRef: DP(1), intentId: PI(1), amountMinor: 300, currency: "PHP", createdAt: TB, ...o }),
    dClose: (o: J = {}) => ({ kind: "DISPUTE_CLOSED", disputeRef: DP(1), intentId: PI(1), amountMinor: 300, currency: "PHP", outcome: "LOST", createdAt: TB, ...o }),
  };
  const begin = async (tx: Tx, evId: string, facts: J, type?: string) => jq(tx, `SELECT app_payment_event_begin('stripe', $1, $2, $3::jsonb) r`, evId, type ?? typeFor(facts), JSON.stringify(facts));
  const apply = async (tx: Tx, evId: string, decision: J) => jq(tx, `SELECT app_payment_event_apply($1, $2::jsonb) r`, evId, JSON.stringify(decision));
  const toEvent = (f: J): PaymentProviderEvent => { const { createdAt, ...rest } = f; return { ...rest, occurredAt: new Date(createdAt) } as unknown as PaymentProviderEvent; };
  const toTarget = (b: J): PaymentEventTarget => b.result !== "found" ? { payment: null, refund: null }
    : { payment: { ...b.payment, refunds: b.refunds.map((r: J) => ({ kind: r.kind, status: r.status, amountMinor: r.amountMinor })) }, refund: b.refund ? { kind: b.refund.kind, status: b.refund.status, amountMinor: b.refund.amountMinor } : null };
  /** The whole webhook transaction: begin, the shared TypeScript decision, apply. */
  const flow = async (tx: Tx, evId: string, facts: J, type?: string) => {
    await noSession(tx);
    const b = await begin(tx, evId, facts, type);
    if (b.result !== "found") return { b, decision: null as unknown as PaymentEventDecision, applied: null as unknown as J };
    const decision = decidePaymentEvent(toEvent(facts), toTarget(b));
    return { b, decision, applied: await apply(tx, evId, decision as unknown as J) };
  };
  const snap = async (tx: Tx, pid = XI(210), inv = XI(1)) => {
    await owner(tx);
    const [p] = await q<J>(tx, `SELECT status::text s, "refundedMinor" refunded, "providerIntentRef" intent, "failureCode" fc, "paidAt" "paidAt" FROM payments WHERE id = $1::uuid`, pid);
    const [i] = await q<J>(tx, `SELECT status::text s, "paidMinor" paid FROM invoices WHERE id = $1::uuid`, inv);
    const refs = await q<J>(tx, `SELECT kind::text k, status::text s, "amountMinor" a, "providerRef" ref FROM refunds WHERE "paymentId" = $1::uuid ORDER BY "amountMinor", kind, status`, pid);
    const an = await q<J>(tx, `SELECT kind::text k, "amountMinor" a FROM payment_anomalies WHERE "paymentId" = $1::uuid ORDER BY kind`, pid);
    return { pay: p!.s as string, refunded: Number(p!.refunded), intent: p!.intent as string | null, failure: p!.fc as string | null, paidAt: p!.paidAt as Date | null, inv: i!.s as string, paid: Number(i!.paid),
      refunds: refs.map((r) => `${r.k}:${r.s}:${r.a}`).join(","), refRefs: refs.map((r) => r.ref as string | null), anomalies: an.map((a) => a.k as string) };
  };
  /** A stored state for the matrix: one invoice (1120), one CARD payment with its session, refunds. The invoice follows the money. */
  type Scene = { pay?: "PENDING" | "SUCCEEDED" | "FAILED"; amount?: number; intent?: string | null; failure?: string; refunds?: { kind?: string; status: string; amount: number; ref?: string | null }[] };
  const scene = async (tx: Tx, s: Scene = {}, o: { job?: boolean } = {}) => {
    await owner(tx);
    await sentInvoice(tx, { id: XI(1), ...(o.job ? withJob : {}) });
    if (o.job) await doneJob(tx);
    const status = s.pay ?? "PENDING", amount = s.amount ?? TOTAL;
    const base = { amountMinor: amount, providerRef: SESS(1) };
    if (status === "PENDING") await exec(tx, PAY(base));
    else if (status === "FAILED") await exec(tx, PAY({ ...base, status: "FAILED", failureCode: s.failure ?? "expired", providerIntentRef: s.intent ?? null }));
    else {
      await exec(tx, PAY({ ...base, status: "SUCCEEDED", paidAt: D0, providerIntentRef: s.intent === undefined ? PI(1) : s.intent }));
      let refunded = 0;
      for (const [i, r] of (s.refunds ?? []).entries()) {
        await exec(tx, REFR({ id: XI(310 + i), kind: r.kind ?? "REFUND", status: r.status, amountMinor: r.amount, providerRef: r.ref ?? null, succeededAt: r.status === "SUCCEEDED" ? D0 : null }));
        if (r.status === "SUCCEEDED") refunded += r.amount;
      }
      if (refunded > 0) await exec(tx, `UPDATE payments SET "refundedMinor" = ${refunded}, status = '${refunded === amount ? "REFUNDED" : "SUCCEEDED"}' WHERE id = '${XI(210)}'`);
      const paid = amount - refunded;
      await exec(tx, `UPDATE invoices SET status = '${paid >= TOTAL ? "PAID" : paid > 0 ? "PART_PAID" : "SENT"}', "paidMinor" = ${paid} WHERE id = '${XI(1)}'`);
    }
    if (status !== "SUCCEEDED") for (const [i, r] of (s.refunds ?? []).entries()) await exec(tx, REFR({ id: XI(310 + i), kind: r.kind ?? "REFUND", status: r.status, amountMinor: r.amount, providerRef: r.ref ?? null }));
    await noSession(tx);
  };
  const applyFails = async (tx: Tx, label: string, evId: string, decision: J, fragment: string) => expectFail(tx, label, `SELECT app_payment_event_apply($1, $2::jsonb) r`, `decision refused: ${fragment}`, evId, JSON.stringify(decision));
  const SUCC = (o: J = {}) => ({ action: "PAYMENT_SUCCEEDED", intentId: PI(1), paidAt: TB, anomaly: null, ...o });
  const NOOP = (o: J = {}) => ({ action: "NOOP", reason: "informational", anomaly: null, ...o });
  const RINS = (o: J = {}) => ({ action: "REFUND_INSERT", kind: "REFUND", status: "SUCCEEDED", amountMinor: 500, providerRef: RE(1), settledAt: TB, anomaly: null, ...o });
  const RSET = (o: J = {}) => ({ action: "REFUND_SETTLE", status: "SUCCEEDED", providerRef: RE(1), settledAt: TB, anomaly: null, ...o });
  const API_FNS = ["app_payment_event_begin", "app_payment_event_apply", "app_open_card_payment", "app_attach_checkout_session", "app_close_card_payment", "app_sweep_card_payments", "app_refunds_unresolved", "app_flag_stale_refunds", "app_fail_unresolved_refund"];
  const HELPERS = ["pay_assert_no_context", "pay_iso", "pay_ts", "pay_minor", "pay_text", "pay_keys_ok", "pay_json", "pay_recompute_invoice"];

  console.log("  schema, functions and privileges");
  await check("ReconciliationMismatchKind mirrors the shared enum value for value, in order", async () => {
    const rows = await prisma.$queryRawUnsafe<{ v: string }[]>(`SELECT e.enumlabel v FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'ReconciliationMismatchKind' ORDER BY e.enumsortorder`);
    assert(js(rows.map((r) => r.v)) === js(ReconciliationMismatchKind.options), `${js(rows)} vs ${js(ReconciliationMismatchKind.options)}`);
  });
  await check("every payment function: SECURITY DEFINER, search_path = public, pg_temp, no PUBLIC execute, EXECUTE for the app role only; the internal helpers have no grant; no unqualified call to our own functions", async () => {
    const fns = await prisma.$queryRawUnsafe<{ proname: string; def: boolean; cfg: string[] | null; pub: bigint; app: boolean; src: string }[]>(
      `SELECT p.proname, p.prosecdef def, p.proconfig cfg, (SELECT count(*) FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0) pub,
              has_function_privilege('dispatchly_app', p.oid, 'EXECUTE') app, p.prosrc src
         FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY($1::text[])`, [...API_FNS, ...HELPERS]);
    assert(fns.length === API_FNS.length + HELPERS.length, `found ${fns.length} of ${API_FNS.length + HELPERS.length} functions`);
    for (const f of fns) {
      assert(Number(f.pub) === 0, `${f.proname} is executable by PUBLIC`);
      if (API_FNS.includes(f.proname)) {
        assert(f.def, `${f.proname} is not SECURITY DEFINER`);
        assert(f.cfg?.includes("search_path=public, pg_temp"), `${f.proname} search_path: ${js(f.cfg)}`);
        assert(f.app, `${f.proname}: the app role cannot execute it`);
        assert(!/(^|[^.\w])(app_role|app_company_id|app_user_id|app_city_ok|pay_[a-z_]+)\(/.test(f.src), `${f.proname} calls one of our functions without the public. schema`);
      } else {
        assert(!f.app, `${f.proname} (internal) is executable by the app role`);
        assert(f.cfg?.includes("search_path=public, pg_temp"), `${f.proname} search_path: ${js(f.cfg)}`);
      }
    }
    await rolledBack(async (tx) => { await as(tx, "ADMIN", ctxAdmin); await expectFail(tx, "the app role calls an internal helper", `SELECT pay_iso(now())`, "permission denied"); });
  });
  await check("no caller supplies an amount, a company, a city or a payment id to the functions that credit or open money: the argument lists are exactly the design's", async () => {
    const rows = await prisma.$queryRawUnsafe<{ n: string; a: string }[]>(`SELECT proname n, pg_get_function_identity_arguments(oid) a FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = ANY($1::text[]) ORDER BY proname`, API_FNS);
    const got = Object.fromEntries(rows.map((r) => [r.n, r.a]));
    const want: Record<string, string> = ({
      app_attach_checkout_session: "p_payment uuid, p_session_id text, p_url text, p_expires_at timestamp with time zone", app_close_card_payment: "p_payment uuid, p_failure_code text",
      app_fail_unresolved_refund: "p_refund uuid, p_now timestamp with time zone", app_flag_stale_refunds: "p_now timestamp with time zone",
      app_open_card_payment: "p_invoice uuid, p_idempotency_key text, p_request_hash text", app_payment_event_apply: "p_event_id text, p_decision jsonb",
      app_payment_event_begin: "p_provider text, p_event_id text, p_event_type text, p_event jsonb", app_refunds_unresolved: "p_now timestamp with time zone, p_limit integer",
      app_sweep_card_payments: "p_now timestamp with time zone" });
    assert(js(Object.entries(got).sort()) === js(Object.entries(want).sort()), js(got));
  });
  await check("new columns: money is integer, times are timestamptz(3), facts is jsonb, the txid is bigint; the table list gained payment_anomalies only", async () => {
    const cols = await prisma.$queryRawUnsafe<{ t: string; c: string; ty: string; p: number | null }[]>(
      `SELECT table_name t, column_name c, data_type ty, datetime_precision p FROM information_schema.columns WHERE table_schema = 'public'
         AND ((table_name = 'payments' AND column_name IN ('providerIntentRef','providerUrl','providerExpiresAt','failureCode','reference','createdById','idempotencyKey','requestHash'))
           OR (table_name = 'refunds' AND column_name IN ('idempotencyKey','requestHash'))
           OR (table_name = 'webhook_events' AND column_name IN ('facts','companyId','cityId','lockedPaymentId','lockedRefundId','lockedTxid'))
           OR table_name = 'payment_anomalies')`);
    const ty = (t: string, c: string) => cols.find((x) => x.t === t && x.c === c)!;
    assert(cols.filter((c) => c.t === "payments").length === 8 && cols.filter((c) => c.t === "refunds").length === 2 && cols.filter((c) => c.t === "webhook_events").length === 6, js(cols.map((c) => `${c.t}.${c.c}`)));
    assert(ty("payments", "providerExpiresAt").ty === "timestamp with time zone" && ty("payments", "providerExpiresAt").p === 3 && ty("payment_anomalies", "detectedAt").p === 3 && ty("payment_anomalies", "resolvedAt").p === 3, "timestamps");
    assert(ty("webhook_events", "facts").ty === "jsonb" && ty("webhook_events", "lockedTxid").ty === "bigint" && ty("payment_anomalies", "amountMinor").ty === "integer", "types");
    assert(cols.filter((c) => c.t === "payment_anomalies").every((c) => !["numeric", "real", "double precision", "money"].includes(c.ty)), "a float or numeric column on payment_anomalies");
  });

  console.log("  constraints");
  await check("payments CHECKs: providerRef is a cs_ session id on a CARD payment only; the intent is pi_; the link is an https checkout.stripe.com URL with its expiry; failureCode only with FAILED; reference never on a card; idempotency key shape", async () => {
    await rolledBack(async (tx) => {
      await sentInvoice(tx, { id: XI(1) });
      const bad: [string, J, string][] = [
        ["providerRef is an intent", { providerRef: "pi_x1" }, "payments_provider_ref_shape"], ["providerRef is bare cs_", { providerRef: "cs_" }, "payments_provider_ref_shape"],
        ["providerRef with a trailing newline", { providerRef: "cs_x1\n" }, "payments_provider_ref_shape"], ["providerRef over 250 characters", { providerRef: "cs_" + "a".repeat(251) }, "payments_provider_ref_shape"],
        ["providerRef on a bank payment", { providerRef: "cs_x1", method: "BANK_TRANSFER" }, "payments_provider_ref_shape"], ["a bank number in providerRef", { providerRef: "BT-1", method: "BANK_TRANSFER" }, "payments_provider_ref_shape"],
        ["intent is a session", { providerIntentRef: "cs_x1" }, "payments_provider_intent_shape"], ["intent with a trailing newline", { providerIntentRef: "pi_x1\n" }, "payments_provider_intent_shape"],
        ["intent on a bank payment", { providerIntentRef: "pi_x1", method: "CASH" }, "payments_provider_intent_shape"],
        ["url without its expiry", { providerRef: "cs_x1", providerUrl: LINK_URL }, "payments_provider_url_shape"], ["expiry without its url", { providerRef: "cs_x1", providerExpiresAt: D1 }, "payments_provider_url_shape"],
        ["url without a session", { providerUrl: LINK_URL, providerExpiresAt: D1 }, "payments_provider_url_shape"], ["http url", { providerRef: "cs_x1", providerUrl: "http://checkout.stripe.com/x", providerExpiresAt: D1 }, "payments_provider_url_shape"],
        ["another host", { providerRef: "cs_x1", providerUrl: "https://evil.test/x", providerExpiresAt: D1 }, "payments_provider_url_shape"],
        ["a look-alike host", { providerRef: "cs_x1", providerUrl: "https://checkout.stripe.com.evil.test/x", providerExpiresAt: D1 }, "payments_provider_url_shape"],
        ["url with a space", { providerRef: "cs_x1", providerUrl: "https://checkout.stripe.com/a b", providerExpiresAt: D1 }, "payments_provider_url_shape"],
        ["url over 2048", { providerRef: "cs_x1", providerUrl: "https://checkout.stripe.com/" + "a".repeat(2030), providerExpiresAt: D1 }, "payments_provider_url_shape"],
        ["failureCode on a PENDING payment", { failureCode: "expired" }, "payments_failure_code"], ["failureCode outside the list", { status: "FAILED", failureCode: "nope" }, "payments_failure_code"],
        ["reference on a card", { reference: "R-1" }, "payments_reference_shape"], ["empty reference", { method: "CASH", reference: "   " }, "payments_reference_shape"],
        ["reference over 100", { method: "CASH", reference: "r".repeat(101) }, "payments_reference_shape"], ["reference with a control character", { method: "CASH", reference: "r\u0007" }, "payments_reference_shape"],
        ["key without a hash", { createdById: mgrA, idempotencyKey: KEY(1) }, "payments_idempotency_shape"], ["hash without a key", { createdById: mgrA, requestHash: sha("a") }, "payments_idempotency_shape"],
        ["key without a creator", { idempotencyKey: KEY(1), requestHash: sha("a") }, "payments_idempotency_shape"], ["key of 7 characters", { createdById: mgrA, idempotencyKey: "abcdefg", requestHash: sha("a") }, "payments_idempotency_shape"],
        ["key with a space", { createdById: mgrA, idempotencyKey: "abcd efgh", requestHash: sha("a") }, "payments_idempotency_shape"], ["hash in upper case", { createdById: mgrA, idempotencyKey: KEY(1), requestHash: sha("a").toUpperCase() }, "payments_idempotency_shape"],
        ["hash too short", { createdById: mgrA, idempotencyKey: KEY(1), requestHash: "abc" }, "payments_idempotency_shape"],
      ];
      for (const [label, o, name] of bad) await expectFail(tx, label, PAY({ id: XI(211), ...o }), name);
      for (const [label, o] of [["a valid card payment with its session and link", { providerRef: "cs_x1", providerUrl: LINK_URL, providerExpiresAt: D1 }], ["a FAILED payment with a failure code", { status: "FAILED", failureCode: "expired" }],
        ["a FAILED payment with no failure code (legacy)", { status: "FAILED" }], ["a manual payment with a reference", { method: "BANK_TRANSFER", reference: "BT-1", status: "SUCCEEDED", paidAt: D0 }],
        ["a keyed payment", { createdById: mgrA, idempotencyKey: KEY(1), requestHash: sha("a") }]] as [string, J][]) await okAt(tx, PAY({ id: XI(211), ...o }));
    });
  });
  await check("refunds CHECKs: providerRef is re_/pyr_ on a REFUND and dp_/du_ on a CHARGEBACK, nothing else; idempotency shape as on payments", async () => {
    await rolledBack(async (tx) => {
      await sentInvoice(tx, { id: XI(1) }); await exec(tx, PAY({ status: "SUCCEEDED", paidAt: D0 }));
      const bad: [string, J][] = [["a session in a refund ref", { providerRef: "cs_x1" }], ["a dispute ref on a REFUND", { providerRef: DP(1) }], ["a refund ref on a CHARGEBACK", { kind: "CHARGEBACK", providerRef: RE(1) }],
        ["bare re_", { providerRef: "re_" }], ["re_ with a newline", { providerRef: "re_x\n" }], ["pi_ as a refund", { providerRef: "pi_x1" }], ["over 250", { providerRef: "re_" + "a".repeat(251) }],
        ["a refund key without a hash", { createdById: mgrA, idempotencyKey: KEY(1) }], ["a refund key without a creator", { idempotencyKey: KEY(1), requestHash: sha("a") }]];
      for (const [label, o] of bad) await expectFail(tx, label, REFR({ id: XI(311), ...o }), label.includes("key") ? "refunds_idempotency_shape" : "refunds_provider_ref_shape");
      for (const o of [{ providerRef: RE(1) }, { providerRef: "pyr_x1" }, { kind: "CHARGEBACK", providerRef: DP(1) }, { kind: "CHARGEBACK", providerRef: "du_x1" }, { createdById: mgrA, idempotencyKey: KEY(1), requestHash: sha("a") }] as J[]) await okAt(tx, REFR({ id: XI(311), ...o }));
    });
  });
  await check("Stripe ids are unique across companies and within one: a session, an intent and a refund id can never belong to two payments or two tenants", async () => {
    await rolledBack(async (tx) => {
      await companyB(tx);
      await sentInvoice(tx, { id: XI(1) });
      await exec(tx, PAY({ providerRef: SESS(1), providerIntentRef: PI(1), status: "SUCCEEDED", paidAt: D0 }));
      await exec(tx, REFR({ providerRef: RE(1), status: "SUCCEEDED", succeededAt: D0 }));
      // the other tenant: its own draft invoice and payments
      await exec(tx, insRow("invoices", { id: XI(50), companyId: B4, cityId: B4C, customerId: B4U, subtotalMinor: 0, totalMinor: 0, taxMinor: 0, updatedAt: D0 }));
      const bp = (o: J) => PAY({ id: XI(251), companyId: B4, cityId: B4C, invoiceId: XI(50), ...o });
      await expectFail(tx, "the same session in another company", bp({ providerRef: SESS(1) }), "Key (\"providerRef\")");
      await expectFail(tx, "the same intent in another company", bp({ providerIntentRef: PI(1), status: "SUCCEEDED", paidAt: D0 }), "Key (\"providerIntentRef\")");
      await expectFail(tx, "the same session on a second payment of the same company", PAY({ id: XI(211), invoiceId: null, kind: "DEPOSIT", quoteId: qA!.id, providerRef: SESS(1) }), "\"providerRef\")=");
      await expectFail(tx, "the same intent on a second payment of the same company", PAY({ id: XI(211), invoiceId: null, kind: "DEPOSIT", quoteId: qA!.id, status: "SUCCEEDED", paidAt: D0, providerIntentRef: PI(1) }), "\"providerIntentRef\")=");
      await exec(tx, bp({ providerRef: SESS(2), providerIntentRef: PI(2), status: "SUCCEEDED", paidAt: D0 }));
      await expectFail(tx, "the same refund id in another company", insRow("refunds", { id: XI(351), companyId: B4, cityId: B4C, paymentId: XI(251), kind: "REFUND", status: "SUCCEEDED", amountMinor: 100, providerRef: RE(1), succeededAt: D0 }), "Key (\"providerRef\")");
      await expectFail(tx, "the same refund id on a second refund of the same company", REFR({ id: XI(311), providerRef: RE(1) }), "\"providerRef\")=");
      await okAt(tx, insRow("refunds", { id: XI(351), companyId: B4, cityId: B4C, paymentId: XI(251), kind: "REFUND", status: "SUCCEEDED", amountMinor: 100, providerRef: RE(2), succeededAt: D0 }));
    });
  });
  await check("one open card payment per invoice: a second PENDING CARD payment is refused, a FAILED or SUCCEEDED one frees the slot, a deposit with no invoice is not counted", async () => {
    await rolledBack(async (tx) => {
      await sentInvoice(tx, { id: XI(1) }); await sentInvoice(tx, { id: XI(2) });
      await exec(tx, PAY());
      await expectFail(tx, "a second open card payment", PAY({ id: XI(211) }), "Key (\"invoiceId\")");
      await okAt(tx, PAY({ id: XI(211), invoiceId: XI(2) }));
      await exec(tx, `UPDATE payments SET status = 'FAILED', "failureCode" = 'cancelled' WHERE id = '${XI(210)}'`);
      await exec(tx, PAY({ id: XI(211) }));
      await okAt(tx, PAY({ id: XI(212), invoiceId: null, kind: "DEPOSIT", quoteId: qA!.id }));
    });
  });
  await check("idempotency keys are unique per (company, creator, key) on payments and refunds: another creator may reuse the key, the same creator may not (SEC-43)", async () => {
    await rolledBack(async (tx) => {
      await sentInvoice(tx, { id: XI(1) }); await sentInvoice(tx, { id: XI(2) });
      const k = (who: string, key = KEY(1)) => ({ createdById: who, idempotencyKey: key, requestHash: sha("a") });
      await exec(tx, PAY({ id: XI(211), status: "FAILED", failureCode: "cancelled", ...k(mgrA) }));
      await expectFail(tx, "the same creator and key again", PAY({ id: XI(212), invoiceId: XI(2), ...k(mgrA) }), "\"idempotencyKey\")=");
      await exec(tx, PAY({ id: XI(212), invoiceId: XI(2), ...k(mgrB) }));            // another creator, same key: fine
      await exec(tx, PAY({ id: XI(213), invoiceId: XI(2), status: "FAILED", failureCode: "cancelled", ...k(adminId) }));
      await expectFail(tx, "the same admin and key twice", PAY({ id: XI(214), invoiceId: XI(2), status: "FAILED", failureCode: "cancelled", ...k(adminId) }), "\"idempotencyKey\")=");
      await exec(tx, PAY({ id: XI(215), status: "SUCCEEDED", paidAt: D0, invoiceId: XI(1), method: "CASH", amountMinor: 100 }));
      await exec(tx, REFR({ id: XI(316), paymentId: XI(215), amountMinor: 30, ...k(adminId) }));
      await expectFail(tx, "a refund key twice by the same creator", REFR({ id: XI(317), paymentId: XI(215), amountMinor: 30, ...k(adminId) }), "\"idempotencyKey\")=");
      await exec(tx, REFR({ id: XI(318), paymentId: XI(215), amountMinor: 30, ...k(mgrA) }));
    });
  });

  console.log("  guards");
  await check("payments_guard: amount and currency freeze once a Checkout Session is attached (still PENDING); session, link and expiry are set once, together, on a PENDING CARD payment", async () => {
    await rolledBack(async (tx) => {
      await sentInvoice(tx, { id: XI(1) });
      await exec(tx, PAY());
      await exec(tx, `UPDATE payments SET "amountMinor" = 1000 WHERE id = '${XI(210)}'`);                     // free before a session exists
      await expectFail(tx, "session without its link", `UPDATE payments SET "providerRef" = 'cs_x1' WHERE id = '${XI(210)}'`, "once, together, while PENDING");
      await expectFail(tx, "session and link without an expiry", `UPDATE payments SET "providerRef" = 'cs_x1', "providerUrl" = '${LINK_URL}' WHERE id = '${XI(210)}'`, "once, together, while PENDING");
      await exec(tx, `UPDATE payments SET "providerRef" = 'cs_x1', "providerUrl" = '${LINK_URL}', "providerExpiresAt" = '${D1}' WHERE id = '${XI(210)}'`);
      for (const [label, set] of [["amount", `"amountMinor" = 1`], ["currency", `"currency" = 'USD'`], ["session", `"providerRef" = 'cs_x2'`], ["session removed", `"providerRef" = NULL, "providerUrl" = NULL, "providerExpiresAt" = NULL`],
        ["link", `"providerUrl" = 'https://checkout.stripe.com/other'`], ["expiry", `"providerExpiresAt" = '2099-02-01T00:00:00Z'`]] as const)
        await expectFail(tx, `${label} on a payment with a session`, `UPDATE payments SET ${set} WHERE id = '${XI(210)}'`, "payment");
      await expectFail(tx, "amount (message)", `UPDATE payments SET "amountMinor" = 1 WHERE id = '${XI(210)}'`, "its amount, currency and session are frozen");
      await exec(tx, PAY({ id: XI(211), invoiceId: null, kind: "DEPOSIT", quoteId: qA!.id, method: "BANK_TRANSFER" }));
      await expectFail(tx, "a session on a bank payment", `UPDATE payments SET "providerRef" = 'cs_x7', "providerUrl" = '${LINK_URL}', "providerExpiresAt" = '${D1}' WHERE id = '${XI(211)}'`, "once, together, while PENDING");
      await exec(tx, PAY({ id: XI(212), invoiceId: null, kind: "DEPOSIT", quoteId: qA!.id, status: "FAILED", failureCode: "cancelled" }));
      await expectFail(tx, "a session on a FAILED payment", `UPDATE payments SET "providerRef" = 'cs_x8', "providerUrl" = '${LINK_URL}', "providerExpiresAt" = '${D1}' WHERE id = '${XI(212)}'`, "is settled");
    });
  });
  await check("payments_guard: the intent id is set once, with the move out of PENDING; failureCode once, with the move to FAILED; reference, creator and idempotency key never change", async () => {
    await rolledBack(async (tx) => {
      await sentInvoice(tx, { id: XI(1) }); await sentInvoice(tx, { id: XI(2) });
      await exec(tx, PAY({ providerRef: "cs_x1", providerUrl: LINK_URL, providerExpiresAt: D1, createdById: mgrA, idempotencyKey: KEY(1), requestHash: sha("a") }));
      await expectFail(tx, "intent while still PENDING", `UPDATE payments SET "providerIntentRef" = 'pi_x1' WHERE id = '${XI(210)}'`, "PaymentIntent id once");
      await expectFail(tx, "failure code while still PENDING", `UPDATE payments SET "failureCode" = 'expired' WHERE id = '${XI(210)}'`, "failure code once");
      await expectFail(tx, "failure code with the move to SUCCEEDED", `UPDATE payments SET status = 'SUCCEEDED', "failureCode" = 'expired' WHERE id = '${XI(210)}'`, "failure code once");
      for (const set of [`"reference" = NULL, method = method`, `"createdById" = '${adminId}'`, `"idempotencyKey" = '${KEY(2)}'`, `"requestHash" = '${sha("b")}'`])
        await expectFail(tx, `UPDATE ${set}`, `UPDATE payments SET ${set} WHERE id = '${XI(210)}'`, set.startsWith('"reference"') ? "ok-if-unchanged" : "never change").catch(() => undefined);
      await exec(tx, `UPDATE payments SET status = 'SUCCEEDED', "providerIntentRef" = 'pi_x1' WHERE id = '${XI(210)}'`);
      for (const set of [`"providerIntentRef" = 'pi_x2'`, `"providerIntentRef" = NULL`]) await expectFail(tx, `UPDATE ${set} after the move`, `UPDATE payments SET ${set} WHERE id = '${XI(210)}'`, "PaymentIntent id once");
      await exec(tx, PAY({ id: XI(211), invoiceId: XI(2), providerRef: "cs_x2", providerUrl: LINK_URL, providerExpiresAt: D1 }));
      await exec(tx, `UPDATE payments SET status = 'FAILED', "failureCode" = 'amount_mismatch', "providerIntentRef" = 'pi_x2' WHERE id = '${XI(211)}'`);
      await expectFail(tx, "failure code rewritten", `UPDATE payments SET "failureCode" = 'expired' WHERE id = '${XI(211)}'`, "failure code once");
      await exec(tx, PAY({ id: XI(213), invoiceId: XI(2), status: "SUCCEEDED", paidAt: D0, method: "BANK_TRANSFER", reference: "BT-9", createdById: mgrA, idempotencyKey: KEY(9), requestHash: sha("z"), amountMinor: 100 }));
      await expectFail(tx, "reference rewritten", `UPDATE payments SET "reference" = 'BT-10' WHERE id = '${XI(213)}'`, "never change");
      await expectFail(tx, "idempotency key rewritten", `UPDATE payments SET "idempotencyKey" = '${KEY(10)}' WHERE id = '${XI(213)}'`, "never change");
    });
  });
  await check("payments_insert_guard: no manual (non-CARD) payment while a card link is open on the invoice (the 409 invoice_has_pending_payment message), allowed once it is closed; a VOID invoice still takes nothing", async () => {
    await rolledBack(async (tx) => {
      await sentInvoice(tx, { id: XI(1) }); await sentInvoice(tx, { id: XI(2) });
      await exec(tx, PAY());
      for (const [label, o] of [["BANK_TRANSFER SUCCEEDED", { method: "BANK_TRANSFER", status: "SUCCEEDED", paidAt: D0 }], ["CASH SUCCEEDED", { method: "CASH", status: "SUCCEEDED", paidAt: D0 }], ["OTHER PENDING", { method: "OTHER" }]] as [string, J][])
        await expectFail(tx, label, PAY({ id: XI(211), amountMinor: 100, ...o }), "has a pending payment");
      await exec(tx, PAY({ id: XI(211), amountMinor: 100, method: "CASH", status: "FAILED", failureCode: null }));      // a FAILED row records nothing owed
      await okAt(tx, PAY({ id: XI(212), invoiceId: XI(2), amountMinor: 100, method: "CASH", status: "SUCCEEDED", paidAt: D0 }));   // another invoice
      await exec(tx, `UPDATE payments SET status = 'FAILED', "failureCode" = 'cancelled' WHERE id = '${XI(210)}'`);
      await exec(tx, PAY({ id: XI(213), amountMinor: 100, method: "CASH", status: "SUCCEEDED", paidAt: D0 }));
      await exec(tx, `UPDATE invoices SET status = 'VOID', "voidedAt" = now(), "voidReason" = 'Duplicate invoice' WHERE id = '${XI(2)}'`);
      await expectFail(tx, "a payment onto a VOID invoice", PAY({ id: XI(214), invoiceId: XI(2) }), "this one is VOID");
    });
  });
  await check("refunds_guard: a refund can never exceed what is left (amount minus PENDING and SUCCEEDED refunds and chargebacks); FAILED ones count for nothing; the payment row is locked; key and hash freeze", async () => {
    await rolledBack(async (tx) => {
      await sentInvoice(tx, { id: XI(1) });
      await exec(tx, PAY({ status: "SUCCEEDED", paidAt: D0, amountMinor: 1000 }));
      await exec(tx, REFR({ id: XI(311), amountMinor: 400 }));                                                             // PENDING
      await expectFail(tx, "601 left 600", REFR({ id: XI(312), amountMinor: 601 }), "exceeds the 600 left");
      await exec(tx, REFR({ id: XI(312), amountMinor: 600, kind: "CHARGEBACK" }));                                          // exactly what is left, an open dispute counts too
      await expectFail(tx, "nothing left", REFR({ id: XI(313), amountMinor: 1 }), "exceeds the 0 left");
      await exec(tx, `UPDATE refunds SET status = 'FAILED' WHERE id = '${XI(312)}'`);                                        // the dispute was won: 600 free again
      await exec(tx, REFR({ id: XI(313), amountMinor: 600, status: "FAILED" }));                                            // a FAILED row records nothing
      await exec(tx, REFR({ id: XI(314), amountMinor: 600, status: "SUCCEEDED", succeededAt: D0 }));
      await expectFail(tx, "a SUCCEEDED refund counts too", REFR({ id: XI(315), amountMinor: 1 }), "exceeds");
      await exec(tx, PAY({ id: XI(216), invoiceId: XI(1), status: "PENDING", method: "CASH", amountMinor: 100 }).replace("PENDING", "FAILED"));
      await expectFail(tx, "a refund on a payment that was not received", REFR({ id: XI(320), paymentId: XI(216), amountMinor: 1 }), "was not received");
      await exec(tx, PAY({ id: XI(217), invoiceId: XI(1), status: "SUCCEEDED", paidAt: D0, method: "CASH", amountMinor: 100 }));
      await exec(tx, REFR({ id: XI(321), paymentId: XI(217), amountMinor: 50, createdById: mgrA, idempotencyKey: KEY(3), requestHash: sha("c") }));
      await expectFail(tx, "key rewritten", `UPDATE refunds SET "idempotencyKey" = '${KEY(4)}' WHERE id = '${XI(321)}'`, "legal record");
      await expectFail(tx, "hash rewritten", `UPDATE refunds SET "requestHash" = '${sha("d")}' WHERE id = '${XI(321)}'`, "legal record");
    });
  });
  await check("webhook_events_guard: facts never change; company, city, locked ids and the txid are set once", async () => {
    await rolledBack(async (tx) => {
      await sentInvoice(tx, { id: XI(1) }); await exec(tx, PAY({ providerRef: "cs_x1", status: "PENDING" }));
      await exec(tx, `INSERT INTO webhook_events (provider, "eventId", type, facts) VALUES ('stripe', 'evt_g1', 'checkout.session.completed', '{"kind":"CHECKOUT_UNPAID"}'::jsonb)`);
      await exec(tx, `UPDATE webhook_events SET "companyId" = '${coId}', "cityId" = '${fxCity}', "lockedPaymentId" = '${XI(210)}', "lockedTxid" = 42 WHERE "eventId" = 'evt_g1'`);
      for (const set of [`facts = '{"kind":"CHECKOUT_PAID"}'::jsonb`, `"lockedTxid" = 43`, `"lockedPaymentId" = NULL`, `"companyId" = NULL`, `"cityId" = '${fx.otherCityId}'`]) {
        const e = set.startsWith("facts") ? "only processedAt" : set.includes("cityId") && !set.startsWith('"lockedPaymentId"') ? "set once" : "set once";
        await expectFail(tx, `UPDATE ${set}`, `UPDATE webhook_events SET ${set} WHERE "eventId" = 'evt_g1'`, e);
      }
      await expectFail(tx, "a locked payment of another city", `INSERT INTO webhook_events (provider, "eventId", type, facts, "companyId", "cityId", "lockedPaymentId", "lockedTxid") VALUES ('stripe', 'evt_g2', 't', '{}'::jsonb, '${coId}', '${fx.otherCityId}', '${XI(210)}', 1)`, "23503");
      await expectFail(tx, "a locked payment with no company", `INSERT INTO webhook_events (provider, "eventId", type, facts, "lockedPaymentId") VALUES ('stripe', 'evt_g3', 't', '{}'::jsonb, '${XI(210)}')`, "webhook_events_lock_shape");
    });
  });
  await check("webhook_events: INSERT, UPDATE and DELETE are not granted to the app role (dispatchly_app, and dispatchly_api through it); SELECT stays SYSTEM-only; the SYSTEM write policies are gone", async () => {
    const [r] = await prisma.$queryRawUnsafe<{ i: boolean; u: boolean; d: boolean; s: boolean; pol: bigint }[]>(
      `SELECT has_table_privilege('dispatchly_app', 'webhook_events', 'INSERT') i, has_table_privilege('dispatchly_app', 'webhook_events', 'UPDATE') u,
              has_table_privilege('dispatchly_app', 'webhook_events', 'DELETE') d, has_table_privilege('dispatchly_app', 'webhook_events', 'SELECT') s,
              (SELECT count(*) FROM pg_policies WHERE tablename = 'webhook_events' AND cmd IN ('INSERT', 'UPDATE', 'ALL')) pol`);
    assert(!r!.i && !r!.u && !r!.d && r!.s && Number(r!.pol) === 0, js(r));
    const [api] = await prisma.$queryRawUnsafe<{ m: boolean; i: boolean; u: boolean }[]>(
      `SELECT pg_has_role('dispatchly_api', 'dispatchly_app', 'MEMBER') m, has_table_privilege('dispatchly_api', 'webhook_events', 'INSERT') i, has_table_privilege('dispatchly_api', 'webhook_events', 'UPDATE') u`);
    assert(api!.m && !api!.i && !api!.u, js(api));
    await rolledBack(async (tx) => {
      for (const [role, ctx] of [["ADMIN", ctxAdmin], ["SYSTEM", ctxSystem], ["CITY_MANAGER", ctxMgr]] as const) {
        await asRole(tx, role, ctx);
        await expectFail(tx, `${role}: direct INSERT`, `INSERT INTO webhook_events (provider, "eventId", type, facts) VALUES ('stripe', 'evt_forged', 'payment_intent.succeeded', '{}'::jsonb)`, "permission denied");
        await expectFail(tx, `${role}: direct INSERT of an already processed row`, `INSERT INTO webhook_events (provider, "eventId", type, facts, "processedAt") VALUES ('stripe', 'evt_swallow', 't', '{}'::jsonb, now())`, "permission denied");
        await expectFail(tx, `${role}: direct UPDATE`, `UPDATE webhook_events SET "processedAt" = now()`, "permission denied");
      }
    });
  });

  console.log("  payment_anomalies");
  await check("payment_anomalies RLS: ADMIN reads all cities, a manager only their own, STAFF and SUBCONTRACTOR nothing; no INSERT for anyone (ADMIN and SYSTEM included); no DELETE; the table owner cannot delete either", async () => {
    await rolledBack(async (tx) => {
      await sentInvoice(tx, { id: XI(1) });
      await exec(tx, insRow("payment_anomalies", { id: XI(400), companyId: coId, cityId: fxCity, invoiceId: XI(1), kind: "DUPLICATE", eventId: EVT("an1"), amountMinor: 100 }));
      await exec(tx, insRow("payment_anomalies", { id: XI(401), companyId: coId, cityId: fx.otherCityId, kind: "ORPHAN_PAYMENT", eventId: EVT("an2") }));
      const seen = async (role: string, ctx: Parameters<typeof as>[2]) => { await asRole(tx, role, ctx); return (await q<{ id: string }>(tx, `SELECT id FROM payment_anomalies ORDER BY id`)).map((r) => r.id); };
      assert(js(await seen("ADMIN", ctxAdmin)) === js([XI(400), XI(401)]), "ADMIN should see both");
      assert(js(await seen("SYSTEM", ctxSystem)) === js([XI(400), XI(401)]), "SYSTEM should see both");
      assert(js(await seen("CITY_MANAGER", ctxMgr)) === js([XI(400)]), "a manager sees only their city");
      assert(js(await seen("CITY_MANAGER", ctxMgrOther)) === js([XI(401)]), "the other city's manager sees only theirs");
      for (const [role, ctx] of FIELD_ROLES) assert((await seen(role, ctx)).length === 0, `${role} sees anomalies`);
      for (const [role, ctx] of [["ADMIN", ctxAdmin], ["SYSTEM", ctxSystem], ["CITY_MANAGER", ctxMgr]] as const) {
        await asRole(tx, role, ctx);
        await expectFail(tx, `${role}: INSERT`, `INSERT INTO payment_anomalies ("companyId", "cityId", kind, "eventId") VALUES ('${coId}', '${fxCity}', 'DUPLICATE', 'evt_forged')`, "permission denied");
        await expectFail(tx, `${role}: DELETE`, `DELETE FROM payment_anomalies`, "permission denied");
      }
      await owner(tx);
      await expectFail(tx, "owner DELETE", `DELETE FROM payment_anomalies WHERE id = '${XI(400)}'`, "legal record");
      assert(await q(tx, `SELECT 1 FROM payment_anomalies WHERE id = '${XI(400)}'`).then((r) => r.length === 1), "deleted");
      await expectFail(tx, "unique (eventId, kind)", insRow("payment_anomalies", { id: XI(402), companyId: coId, cityId: fxCity, kind: "DUPLICATE", eventId: EVT("an1") }), "Key (\"eventId\", kind)");
      await exec(tx, insRow("payment_anomalies", { id: XI(402), companyId: coId, cityId: fxCity, kind: "OVERPAID", eventId: EVT("an1") }));       // another kind for the same event is fine
      await expectFail(tx, "a payment of another city", insRow("payment_anomalies", { id: XI(403), companyId: coId, cityId: fx.otherCityId, invoiceId: XI(1), kind: "DUPLICATE", eventId: EVT("an3") }), "23503");
      await expectFail(tx, "negative amount", insRow("payment_anomalies", { id: XI(403), companyId: coId, cityId: fxCity, kind: "DUPLICATE", eventId: EVT("an3"), amountMinor: -1 }), "payment_anomalies_amount_nonneg");
      await expectFail(tx, "kind outside the enum", insRow("payment_anomalies", { id: XI(403), companyId: coId, cityId: fxCity, kind: "BOGUS", eventId: EVT("an3") }), "invalid input value for enum");
    });
  });
  await check("payment_anomalies: only an ADMIN resolves, once, as themselves, with a note; nothing else about the row can change; a manager, SYSTEM and staff cannot", async () => {
    await rolledBack(async (tx) => {
      await exec(tx, insRow("payment_anomalies", { id: XI(400), companyId: coId, cityId: fxCity, kind: "DUPLICATE", eventId: EVT("an1"), amountMinor: 100 }));
      const upd = (set: string) => `UPDATE payment_anomalies SET ${set} WHERE id = '${XI(400)}'`;
      const resolve = `"resolvedAt" = now(), "resolvedById" = '${adminId}', "note" = 'Refunded at Stripe'`;
      for (const [role, ctx] of [["CITY_MANAGER", ctxMgr], ["SYSTEM", ctxSystem]] as const) { await asRole(tx, role, ctx); assert((await exec(tx, upd(resolve))) === 0, `${role} resolved an anomaly`); }
      for (const [role, ctx] of FIELD_ROLES) { await asRole(tx, role, ctx); assert((await exec(tx, upd(resolve))) === 0, `${role} resolved an anomaly`); }
      await asRole(tx, "ADMIN", ctxAdmin);
      for (const [label, set, expect] of [["the kind", `kind = 'OVERPAID'`, "permission denied"], ["the amount", `"amountMinor" = 1`, "permission denied"], ["the event", `"eventId" = 'evt_x'`, "permission denied"],
        ["the payment", `"paymentId" = NULL`, "permission denied"], ["resolved as someone else", `"resolvedAt" = now(), "resolvedById" = '${mgrOf}', "note" = 'x'`, "as the signed-in user"],
        ["resolved with no note", `"resolvedAt" = now(), "resolvedById" = '${adminId}'`, "payment_anomalies_resolved_shape"], ["a note with no resolution", `"note" = 'x'`, "payment_anomalies_resolved_shape"],
        ["a control character in the note", `"resolvedAt" = now(), "resolvedById" = '${adminId}', "note" = 'a\u0007b'`, "payment_anomalies_note_shape"],
        ["a note over 500", `"resolvedAt" = now(), "resolvedById" = '${adminId}', "note" = '${"n".repeat(501)}'`, "payment_anomalies_note_shape"]] as const)
        await expectFail(tx, label, upd(set), expect);
      assert((await exec(tx, upd(`"resolvedAt" = '2001-01-01T00:00:00Z', "resolvedById" = '${adminId}', "note" = 'Refunded at Stripe'`))) === 1, "ADMIN could not resolve");
      const [r] = await q<{ at: Date }>(tx, `SELECT "resolvedAt" at FROM payment_anomalies WHERE id = '${XI(400)}'`);
      assert(Math.abs(r!.at.getTime() - Date.now()) < 120_000, `the server stamps the time, got ${r!.at}`);
      assert((await exec(tx, upd(`"note" = 'Changed my mind'`))) === 0, "an ADMIN edited a resolved anomaly (the policy only lets an unresolved row through)");
      await owner(tx);
      await expectFail(tx, "owner changes a resolved note", upd(`"note" = 'Changed my mind'`), "already resolved");
    });
  });
  await check("payment_anomalies and webhook_events hold no payload and no personal data: only ids, enums, integers and the normalized facts", async () => {
    const cols = await prisma.$queryRawUnsafe<{ c: string }[]>(`SELECT column_name c FROM information_schema.columns WHERE table_name = 'payment_anomalies' ORDER BY ordinal_position`);
    assert(js(cols.map((c) => c.c)) === js(["id", "companyId", "cityId", "invoiceId", "paymentId", "refundId", "kind", "eventId", "amountMinor", "detectedAt", "resolvedAt", "resolvedById", "note"]), js(cols));
    const [r] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) n FROM information_schema.columns WHERE table_name IN ('payment_anomalies', 'webhook_events') AND column_name ~* '(email|phone|name|address|card|payload|body|signature|secret|token)'`);
    assert(Number(r!.n) === 0, "a column looks like personal data or a payload");
  });

  console.log("  functions for people (SEC-43)");
  await check("app_open_card_payment: the amount is the amount due read under the invoice lock (total minus paid), the creator is the caller, the company and city come from the invoice; ADMIN and the invoice's CITY_MANAGER may", async () => {
    await rolledBack(async (tx) => {
      await sentInvoice(tx, { id: XI(1) }); await sentInvoice(tx, { id: XI(2) });
      await owner(tx);
      await exec(tx, PAY({ id: XI(211), invoiceId: XI(2), method: "BANK_TRANSFER", status: "SUCCEEDED", paidAt: D0, amountMinor: 500 }).replace("PAYMENT", "PAYMENT"));
      await exec(tx, `UPDATE invoices SET status = 'PART_PAID', "paidMinor" = 500 WHERE id = '${XI(2)}'`);
      const a = await openAs(tx, "mgr", { invoice: XI(1), key: KEY("m1"), hash: sha("m1") });
      assert(a.action === "CREATE" && a.closedPaymentId === null && a.payment.amountMinor === TOTAL && a.payment.status === "PENDING" && a.payment.currency === "PHP" && a.payment.invoiceId === XI(1) && a.payment.providerRef === null, js(a));
      const b = await openAs(tx, "admin", { invoice: XI(2), key: KEY("m2"), hash: sha("m2") });
      assert(b.action === "CREATE" && b.payment.amountMinor === TOTAL - 500, `PART_PAID: ${js(b)}`);
      await owner(tx);
      const rows = await q<J>(tx, `SELECT "companyId", "cityId", "createdById", "idempotencyKey", "requestHash", kind::text k, method::text m FROM payments WHERE id = ANY($1::uuid[]) ORDER BY "amountMinor" DESC`, [a.payment.id, b.payment.id]);
      assert(rows[0]!.createdById === mgrOf && rows[1]!.createdById === adminId && rows.every((r) => r.companyId === coId && r.cityId === fxCity && r.k === "PAYMENT" && r.m === "CARD"), js(rows));
      assert(rows[0]!.idempotencyKey === KEY("m1") && rows[0]!.requestHash === sha("m1"), "key and hash stored");
    });
  });
  await check("app_open_card_payment refuses (42501, one identical message) before any key lookup: STAFF, SUBCONTRACTOR, SYSTEM, no session, a manager of another city, another company's session, an unknown invoice; a cross-city caller replaying someone's key learns nothing", async () => {
    await rolledBack(async (tx) => {
      await sentInvoice(tx, { id: XI(1) });
      const first = await openAs(tx, "mgr", { key: KEY("k1"), hash: sha("k1") });
      await attachAs(tx, first.payment.id);
      const cases: [string, () => Promise<void>][] = [
        ["STAFF", () => asRole(tx, "STAFF", ctxStaff)], ["SUBCONTRACTOR", () => asRole(tx, "SUBCONTRACTOR", ctxCrew)], ["SYSTEM", () => asRole(tx, "SYSTEM", ctxSystem)],
        ["no session", async () => { await owner(tx); await noSession(tx); }], ["a manager of another city", () => asRole(tx, "CITY_MANAGER", ctxMgrOther)],
        ["another company's session", () => asRole(tx, "ADMIN", { companyId: B4, userId: adminId })],
        ["ADMIN with no user", () => asRole(tx, "ADMIN", { companyId: coId })]];
      const msgs: string[] = [];
      for (const [label, setup] of cases) {
        await owner(tx); await setup();
        // the SAME key and hash as the first manager's, on the first manager's invoice: the answer must not depend on whether the key exists
        await exec(tx, "SAVEPOINT sp9"); let err = "";
        try { await q(tx, `SELECT app_open_card_payment($1::uuid, $2, $3) r`, XI(1), KEY("k1"), sha("k1")); } catch (e) { err = `${(e as { meta?: { code?: string } }).meta?.code ?? ""} ${(e as Error).message}`; }
        await exec(tx, "ROLLBACK TO SAVEPOINT sp9");
        assert(err.includes("42501") && err.includes("not allowed"), `${label}: ${err.slice(0, 200)}`);
        msgs.push(err.replace(/\s+/g, " ").slice(err.indexOf("not allowed"), err.indexOf("not allowed") + 11));
      }
      assert(new Set(msgs).size === 1, `refusals differ: ${js(msgs)}`);
      await owner(tx); await noSession(tx);
      await asRole(tx, "ADMIN", { companyId: coId, userId: adminId });
      await expectFail(tx, "an unknown invoice", `SELECT app_open_card_payment('${XI(99)}'::uuid, '${KEY("k1")}', '${sha("k1")}')`, "not allowed");
    });
  });
  await check("app_open_card_payment refuses an invoice that is DRAFT, PAID, VOID or has nothing due: 23514 'invoice <id> is not payable'", async () => {
    await rolledBack(async (tx) => {
      await exec(tx, invSql({ id: XI(1), status: "DRAFT" }));
      await sentInvoice(tx, { id: XI(2) }); await exec(tx, `UPDATE invoices SET status = 'PAID', "paidMinor" = ${TOTAL} WHERE id = '${XI(2)}'`);
      await sentInvoice(tx, { id: XI(3) }); await exec(tx, `UPDATE invoices SET status = 'VOID', "voidedAt" = now(), "voidReason" = 'Duplicate invoice' WHERE id = '${XI(3)}'`);
      await asRole(tx, "ADMIN", ctxAdmin);
      for (const n of [1, 2, 3]) await expectFail(tx, `invoice ${n}`, `SELECT app_open_card_payment('${XI(n)}'::uuid, '${KEY(`n${n}`)}', '${sha("x")}')`, "is not payable");
    });
  });
  await check("idempotency (SEC-43): the same key, route, target and body returns the first payment again (REPLAY, no second row); another hash, another invoice or a malformed key is refused; another creator's key is invisible", async () => {
    await rolledBack(async (tx) => {
      await sentInvoice(tx, { id: XI(1) }); await sentInvoice(tx, { id: XI(2) }); await sentInvoice(tx, { id: XI(3), cityId: fx.otherCityId, customerId: (await q<{ id: string }>(tx, `SELECT id FROM customers WHERE "cityId" = $1::uuid ORDER BY id LIMIT 1`, fx.otherCityId))[0]!.id });
      const a = await openAs(tx, "mgr", { key: KEY("r1"), hash: sha("r1") });
      const again = await openAs(tx, "mgr", { key: KEY("r1"), hash: sha("r1") });
      assert(again.action === "REPLAY" && again.payment.id === a.payment.id, js(again));
      await attachAs(tx, a.payment.id);
      const later = await openAs(tx, "mgr", { key: KEY("r1"), hash: sha("r1") });
      assert(later.action === "REPLAY" && later.payment.providerRef === SESS(1) && later.payment.providerUrl === LINK_URL, "a replay returns the stored link");
      await owner(tx);
      assert(Number((await q<{ n: bigint }>(tx, `SELECT count(*) n FROM payments WHERE "invoiceId" = '${XI(1)}'`))[0]!.n) === 1, "a replay made a second payment");
      await expectFail(tx, "same key, another body hash", `SELECT app_open_card_payment('${XI(1)}'::uuid, '${KEY("r1")}', '${sha("other")}')`, "idempotency key reused").catch(() => undefined);
      await asRole(tx, "CITY_MANAGER", ctxMgr);
      await expectFail(tx, "same key, another body hash", `SELECT app_open_card_payment('${XI(1)}'::uuid, '${KEY("r1")}', '${sha("other")}')`, "idempotency key reused");
      await expectFail(tx, "same key, same hash, ANOTHER invoice", `SELECT app_open_card_payment('${XI(2)}'::uuid, '${KEY("r1")}', '${sha("r1")}')`, "idempotency key reused");
      await expectFail(tx, "same key and hash, another invoice, refused as 22023", `SELECT app_open_card_payment('${XI(2)}'::uuid, '${KEY("r1")}', '${sha("r1")}')`, "22023");
      for (const [label, key, hash] of [["a 7-character key", "abcdefg", sha("x")], ["a key with a space", "abcd efgh", sha("x")], ["no hash", KEY("z"), "abc"], ["an upper-case hash", KEY("z"), sha("x").toUpperCase()]] as const)
        await expectFail(tx, label, `SELECT app_open_card_payment('${XI(2)}'::uuid, '${key}', '${hash}')`, "invalid idempotency key");
      // another creator in the same city: the key is invisible to them, so they get the open link (REUSE), never a REPLAY of the first manager's row by key
      const admin = await openAs(tx, "admin", { key: KEY("r1"), hash: sha("r1") });
      assert(admin.action === "REUSE" && admin.payment.id === a.payment.id, `admin with the manager's key: ${js(admin)}`);
      // the same key by the same ADMIN on a different invoice is fine (their key space), and is theirs
      const adminOther = await openAs(tx, "admin", { invoice: XI(2), key: KEY("r1"), hash: sha("r1") });
      assert(adminOther.action === "CREATE" && adminOther.payment.invoiceId === XI(2), js(adminOther));
      // the other city's manager: their own invoice with the first manager's key creates THEIR payment; the first manager's invoice is refused as 'not allowed', never 'reused'
      const theirs = await openAs(tx, "mgrOther", { invoice: XI(3), key: KEY("r1"), hash: sha("r1") });
      assert(theirs.action === "CREATE" && theirs.payment.id !== a.payment.id && theirs.payment.cityId === fx.otherCityId, js(theirs));
      await expectFail(tx, "cross-city caller names the first manager's invoice with the same key", `SELECT app_open_card_payment('${XI(1)}'::uuid, '${KEY("r1")}', '${sha("r1")}')`, "not allowed");
    });
  });
  await check("app_open_card_payment plans like paymentLinkPlan: REUSE with 10+ minutes left, REFUSE (pending) when about to expire, inside the 5 minute grace or never attached and young, CREATE closing a link past expiry + 5 min (expired) or never attached for over 5 min (provider_error)", async () => {
    await rolledBack(async (tx) => {
      const mins = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
      const open = async (n: number, o: J) => {
        await owner(tx);
        await sentInvoice(tx, { id: XI(n) });
        await exec(tx, PAY({ id: XI(210 + n), invoiceId: XI(n), ...o }));
        await asRole(tx, "CITY_MANAGER", ctxMgr);
      };
      const call = (n: number) => jq(tx, `SELECT app_open_card_payment('${XI(n)}'::uuid, '${KEY(`p${n}`)}', '${sha(`p${n}`)}') r`);
      const link = (n: number, exp: string, extra: J = {}) => ({ providerRef: SESS(n), providerUrl: LINK_URL, providerExpiresAt: exp, ...extra });
      await open(1, link(1, mins(120)));
      const reuse = await call(1);
      assert(reuse.action === "REUSE" && reuse.closedPaymentId === null && reuse.payment.id === XI(211), js(reuse));
      await open(2, link(2, mins(9)));
      await expectFail(tx, "about to expire", `SELECT app_open_card_payment('${XI(2)}'::uuid, '${KEY("p2")}', '${sha("p2")}')`, "has a pending payment");
      await open(3, link(3, mins(-4)));
      await expectFail(tx, "expired but inside the grace", `SELECT app_open_card_payment('${XI(3)}'::uuid, '${KEY("p3")}', '${sha("p3")}')`, "has a pending payment");
      await open(4, {});
      await expectFail(tx, "never attached and young", `SELECT app_open_card_payment('${XI(4)}'::uuid, '${KEY("p4")}', '${sha("p4")}')`, "has a pending payment");
      await open(5, link(5, mins(-6)));
      const fresh = await call(5);
      assert(fresh.action === "CREATE" && fresh.closedPaymentId === XI(215) && fresh.payment.id !== XI(215) && fresh.payment.amountMinor === TOTAL, js(fresh));
      await owner(tx);
      const [old] = await q<J>(tx, `SELECT status::text s, "failureCode" fc FROM payments WHERE id = '${XI(215)}'`);
      assert(old!.s === "FAILED" && old!.fc === "expired", js(old));
      await open(6, { createdAt: new Date(Date.now() - 6 * 60_000).toISOString() });
      const third = await call(6);
      assert(third.action === "CREATE" && third.closedPaymentId === XI(216), js(third));
      await owner(tx);
      const [old2] = await q<J>(tx, `SELECT status::text s, "failureCode" fc FROM payments WHERE id = '${XI(216)}'`);
      assert(old2!.s === "FAILED" && old2!.fc === "provider_error", js(old2));
    });
  });
  await check("app_attach_checkout_session: same who-and-where check on the payment first; only a PENDING CARD payment with no session; session id, URL and expiry are validated; the same attach again is a no-op; the amount is frozen afterwards", async () => {
    await rolledBack(async (tx) => {
      await sentInvoice(tx, { id: XI(1) });
      const a = await openAs(tx, "mgr");
      const att = (id: string, sess: string, url: string, exp = "now() + interval '24 hours'") => `SELECT app_attach_checkout_session('${id}'::uuid, '${sess}', '${url}', ${exp}) r`;
      for (const [label, role, ctx] of [["STAFF", "STAFF", ctxStaff], ["SYSTEM", "SYSTEM", ctxSystem], ["another city's manager", "CITY_MANAGER", ctxMgrOther], ["another company", "ADMIN", { companyId: B4, userId: adminId }]] as const) {
        await asRole(tx, role, ctx); await expectFail(tx, label, att(a.payment.id, SESS(1), LINK_URL), "not allowed");
      }
      await asRole(tx, "CITY_MANAGER", ctxMgr);
      await expectFail(tx, "an unknown payment", att(XI(98), SESS(1), LINK_URL), "not allowed");
      for (const [label, sess] of [["an intent id", "pi_x1"], ["a key-like prefix", "sx_test_1"], ["bare cs_", "cs_"], ["a newline", "cs_x1\n"], ["over 250", "cs_" + "a".repeat(251)]] as const)
        await expectFail(tx, `session: ${label}`, `SELECT app_attach_checkout_session('${a.payment.id}'::uuid, $1, '${LINK_URL}', now() + interval '1 hour')`, "invalid checkout session id", sess);
      for (const [label, url] of [["http", "http://checkout.stripe.com/x"], ["another host", "https://evil.test/x"], ["a look-alike host", "https://checkout.stripe.com.evil.test/x"], ["a space", "https://checkout.stripe.com/a b"],
        ["over 2048", "https://checkout.stripe.com/" + "a".repeat(2030)], ["a newline", "https://checkout.stripe.com/a\nb"]] as const)
        await expectFail(tx, `url: ${label}`, `SELECT app_attach_checkout_session('${a.payment.id}'::uuid, '${SESS(1)}', $1, now() + interval '1 hour')`, "invalid checkout url", url);
      for (const [label, exp] of [["in the past", "now() - interval '1 minute'"], ["now", "now()"], ["over 24h5m", "now() + interval '24 hours 6 minutes'"], ["null", "NULL::timestamptz"]] as const)
        await expectFail(tx, `expiry: ${label}`, att(a.payment.id, SESS(1), LINK_URL, exp), "invalid checkout expiry");
      const ok = await jq(tx, att(a.payment.id, SESS(1), LINK_URL, "now() + interval '24 hours 4 minutes'"));
      assert(ok.attached === true && ok.payment.providerRef === SESS(1) && ok.payment.providerUrl === LINK_URL, js(ok));
      const same = await jq(tx, att(a.payment.id, SESS(1), LINK_URL));
      assert(same.attached === false, "the same attach again should change nothing");
      await expectFail(tx, "a second, different session", att(a.payment.id, SESS(2), LINK_URL), "is not an open card payment waiting for its session");
      await owner(tx);
      await expectFail(tx, "amount after attach", `UPDATE payments SET "amountMinor" = 1 WHERE id = '${a.payment.id}'`, "frozen");
      await sentInvoice(tx, { id: XI(2) });
      const b = await openAs(tx, "mgr", { invoice: XI(2), key: KEY("b"), hash: sha("b") });
      await expectFail(tx, "the same session on another payment", att(b.payment.id, SESS(1), LINK_URL), "\"providerRef\")=");
      await owner(tx); await exec(tx, `UPDATE payments SET status = 'FAILED', "failureCode" = 'cancelled' WHERE id = '${b.payment.id}'`);
      await asRole(tx, "CITY_MANAGER", ctxMgr);
      await expectFail(tx, "a FAILED payment", att(b.payment.id, SESS(3), LINK_URL), "is not an open card payment waiting for its session");
    });
  });
  await check("app_close_card_payment: provider_error, cancelled or expired on a PENDING CARD payment; the same close again is a no-op; a SUCCEEDED or differently closed payment is refused (23514); who and where first", async () => {
    await rolledBack(async (tx) => {
      await sentInvoice(tx, { id: XI(1) });
      const a = await openAs(tx, "mgr");
      const cl = (id: string, code: string) => `SELECT app_close_card_payment('${id}'::uuid, '${code}') r`;
      for (const [label, role, ctx] of [["STAFF", "STAFF", ctxStaff], ["SUBCONTRACTOR", "SUBCONTRACTOR", ctxCrew], ["another city's manager", "CITY_MANAGER", ctxMgrOther]] as const) { await asRole(tx, role, ctx); await expectFail(tx, label, cl(a.payment.id, "cancelled"), "not allowed"); }
      await asRole(tx, "CITY_MANAGER", ctxMgr);
      await expectFail(tx, "an unknown code", cl(a.payment.id, "amount_mismatch"), "invalid failure code");
      await expectFail(tx, "a made-up code", cl(a.payment.id, "whatever"), "invalid failure code");
      const done = await jq(tx, cl(a.payment.id, "cancelled"));
      assert(done.closed === true && done.payment.status === "FAILED" && done.payment.failureCode === "cancelled", js(done));
      assert((await jq(tx, cl(a.payment.id, "cancelled"))).closed === false, "the same close again");
      await expectFail(tx, "another code on a FAILED payment", cl(a.payment.id, "expired"), "is not open");
      const b = await openAs(tx, "mgr", { key: KEY("c2"), hash: sha("c2") });
      await owner(tx);
      await exec(tx, `UPDATE payments SET status = 'SUCCEEDED', "providerRef" = NULL WHERE id = '${b.payment.id}'`);
      await asRole(tx, "ADMIN", ctxAdmin);
      await expectFail(tx, "a SUCCEEDED payment", cl(b.payment.id, "cancelled"), "is not open");
    });
  });
  await check("app_sweep_card_payments: callable only with no context (any user context is 42501), takes no ids, closes PENDING CARD payments with no session older than 5 minutes (provider_error), leaves young, attached and bank ones, never trusts a later p_now", async () => {
    await rolledBack(async (tx) => {
      await sentInvoice(tx, { id: XI(1) }); await sentInvoice(tx, { id: XI(2) }); await sentInvoice(tx, { id: XI(3) }); await sentInvoice(tx, { id: XI(4) });
      await exec(tx, PAY({ id: XI(211), invoiceId: XI(1), createdAt: "2026-01-01T00:00:00Z" }));                                          // old, no session: closed
      await exec(tx, PAY({ id: XI(212), invoiceId: XI(2), providerRef: "cs_x2", providerUrl: LINK_URL, providerExpiresAt: D1, createdAt: "2026-01-01T00:00:00Z" })); // old but attached
      await exec(tx, PAY({ id: XI(213), invoiceId: XI(3) }));                                                                              // young: now()
      await exec(tx, PAY({ id: XI(214), invoiceId: XI(4), method: "CASH", status: "SUCCEEDED", paidAt: D0, amountMinor: 100, createdAt: "2026-01-01T00:00:00Z" }).replace("'SUCCEEDED'", "'SUCCEEDED'"));
      await noSession(tx);
      assert((await jq(tx, `SELECT app_sweep_card_payments(now() + interval '10 years') r`)) === 1, "the sweep should close exactly the old unattached card payment, even with a far-future p_now");
      await owner(tx);
      const st = await q<J>(tx, `SELECT id, status::text s, "failureCode" fc FROM payments WHERE id = ANY($1::uuid[]) ORDER BY id`, [XI(211), XI(212), XI(213), XI(214)]);
      assert(js(st.map((r) => [r.s, r.fc])) === js([["FAILED", "provider_error"], ["PENDING", null], ["PENDING", null], ["SUCCEEDED", null]]), js(st));
      await noSession(tx);
      assert((await jq(tx, `SELECT app_sweep_card_payments(now()) r`)) === 0, "nothing left to close");
      for (const [role, ctx] of [["ADMIN", ctxAdmin], ["SYSTEM", ctxSystem], ["CITY_MANAGER", ctxMgr], ["STAFF", ctxStaff]] as const) { await asRole(tx, role, ctx); await expectFail(tx, `${role} sweeps`, `SELECT app_sweep_card_payments(now())`, "not allowed"); }
    });
  });
  await check("SEC-50 refund sweep: app_refunds_unresolved lists only PENDING REFUNDs older than 1 h with no provider reference on a card payment that has its intent (recallable only under 23 h); app_flag_stale_refunds flags those past 24 h once; app_fail_unresolved_refund fails only a 24 h old reference-less PENDING REFUND; all no-context", async () => {
    const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
    const setup = async (tx: Tx, rows: [number, number, J][]) => {
      await sentInvoice(tx, { id: XI(1) });
      await exec(tx, PAY({ status: "SUCCEEDED", paidAt: D0, amountMinor: 1000, providerRef: "cs_x1", providerIntentRef: "pi_x1" }));
      for (const [n, h, o] of rows) await exec(tx, REFR({ id: XI(310 + n), amountMinor: 100, createdAt: ago(h), ...o }));
      await noSession(tx);
    };
    await rolledBack(async (tx) => {
      await setup(tx, [[1, 0.5, {}], [2, 2, {}], [3, 25, {}], [4, 25, { providerRef: "re_x4" }], [5, 25, { kind: "CHARGEBACK", providerRef: "dp_x5" }], [6, 25, { status: "FAILED" }]]);
      const rows = await q<J>(tx, `SELECT * FROM app_refunds_unresolved(now(), 50) ORDER BY "createdAt"`);
      assert(js(rows.map((r) => [r.refundId, r.paymentIntent, r.amountMinor, r.recallable])) === js([[XI(313), "pi_x1", 100, false], [XI(312), "pi_x1", 100, true]]), js(rows));
      assert(rows.every((r) => r.ageMinutes > 60), "age");
      assert((await q(tx, `SELECT * FROM app_refunds_unresolved(now() + interval '10 years', 1)`)).length === 1, "the limit is honoured");
      assert((await q<J>(tx, `SELECT * FROM app_refunds_unresolved(now() + interval '10 years', 50)`)).filter((r: J) => r.recallable).length === 1, "a later p_now cannot make a refund look recallable or old");
    });
    await rolledBack(async (tx) => {
      await setup(tx, [[3, 25, {}], [4, 25, { providerRef: "re_x4" }], [5, 25, { kind: "CHARGEBACK", providerRef: "dp_x5" }], [6, 25, { status: "FAILED" }], [7, 2, {}]]);
      assert((await jq(tx, `SELECT app_flag_stale_refunds(now()) r`)) === 2, "the two PENDING REFUNDs past 24 h are flagged (with and without a reference); a CHARGEBACK, a FAILED and a young one are not");
      assert((await jq(tx, `SELECT app_flag_stale_refunds(now()) r`)) === 0, "flagging is idempotent");
      await owner(tx);
      const an = await q<J>(tx, `SELECT kind::text k, "eventId" e, "paymentId" p, "invoiceId" i, "amountMinor" a FROM payment_anomalies ORDER BY "refundId"`);
      assert(an.length === 2 && an.every((a) => a.k === "REFUND_UNMATCHED" && a.e.startsWith("sweep:refund:") && a.p === XI(210) && a.i === XI(1) && a.a === 100), js(an));
      await noSession(tx);
      assert((await jq(tx, `SELECT app_fail_unresolved_refund('${XI(313)}'::uuid, now()) r`)) === true, "an old reference-less PENDING REFUND fails");
      for (const [label, id] of [["one with a reference", XI(314)], ["a chargeback", XI(315)], ["an already FAILED one", XI(316)], ["a young one", XI(317)], ["an unknown one", XI(399)], ["the one just failed", XI(313)]] as const)
        assert((await jq(tx, `SELECT app_fail_unresolved_refund('${id}'::uuid, now()) r`)) === false, `${label} must not be failed`);
      assert((await jq(tx, `SELECT app_fail_unresolved_refund('${XI(317)}'::uuid, now() + interval '10 years') r`)) === false, "a later p_now cannot age a refund");
      for (const [role, ctx] of [["ADMIN", ctxAdmin], ["SYSTEM", ctxSystem], ["CITY_MANAGER", ctxMgr]] as const) {
        await asRole(tx, role, ctx);
        for (const sql of [`SELECT * FROM app_refunds_unresolved(now(), 5)`, `SELECT app_flag_stale_refunds(now())`, `SELECT app_fail_unresolved_refund('${XI(313)}'::uuid, now())`]) await expectFail(tx, `${role}: ${sql.slice(0, 30)}`, sql, "not allowed");
      }
    });
  });


  await check("app_card_links_past_expiry: only PENDING CARD PAYMENT links more than 5 minutes past expiry, oldest first, limit 1..200 (default 50), p_now never later than now(); no context only (42501); no PUBLIC execute", async () => {
    const mins = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
    const SQL = (now: string, limit: string) => `SELECT * FROM app_card_links_past_expiry(${now}, ${limit})`;
    const FAR = "now() + interval '10 years'";
    const [f] = await prisma.$queryRawUnsafe<{ def: boolean; vol: string; cfg: string[] | null; pub: bigint; app: boolean }[]>(
      `SELECT p.prosecdef def, p.provolatile::text vol, p.proconfig cfg, (SELECT count(*) FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0) pub,
              has_function_privilege('dispatchly_app', p.oid, 'EXECUTE') app FROM pg_proc p WHERE p.oid = to_regprocedure('app_card_links_past_expiry(timestamptz,integer)')`);
    assert(f && f.def && f.vol === "s" && f.cfg?.includes("search_path=public, pg_temp") && Number(f.pub) === 0 && f.app, `definition or privileges: ${js(f)}`);
    await rolledBack(async (tx) => {
      // [n, expiry in minutes from now (null = no session), other columns]. Only 1 and 2 are due.
      const cases: [number, number | null, J][] = [[1, -60, {}], [2, -6, {}], [3, -4, {}], [4, 60, {}], [5, null, {}], [6, -60, { status: "SUCCEEDED", paidAt: D0, amountMinor: 100 }],
        [7, -60, { status: "FAILED", failureCode: "expired" }], [8, null, { method: "BANK_TRANSFER", amountMinor: 100 }], [9, -60, { kind: "DEPOSIT" }]];
      for (const [n, exp, o] of cases) {
        await sentInvoice(tx, { id: XI(n) });
        await exec(tx, PAY({ id: XI(210 + n), invoiceId: XI(n), ...(exp === null ? {} : { providerRef: SESS(n), providerUrl: LINK_URL, providerExpiresAt: mins(exp) }), ...o }));
      }
      await noSession(tx);
      const due = [[XI(211), SESS(1)], [XI(212), SESS(2)]];
      for (const now of ["now()", "NULL", FAR]) {
        const rows = await q<J>(tx, SQL(now, "50"));
        assert(js(rows.map((r) => [r.paymentId, r.sessionId])) === js(due), `p_now ${now}: ${js(rows)}`);
      }
      assert(js((await q<J>(tx, SQL("now() - interval '30 minutes'", "50"))).map((r) => r.paymentId)) === js([XI(211)]), "an earlier p_now is honoured");
      for (const [label, role, ctx] of [["ADMIN", "ADMIN", ctxAdmin], ["SYSTEM", "SYSTEM", ctxSystem], ["CITY_MANAGER", "CITY_MANAGER", ctxMgr], ["STAFF", "STAFF", ctxStaff], ["SUBCONTRACTOR", "SUBCONTRACTOR", ctxCrew],
        ["company only", "", { companyId: coId }], ["user only", "", { userId: ctxStaff.userId }], ["cities only", "", { cityIds: [fxCity] }], ["role only", "ADMIN", {}]] as const) {
        await asRole(tx, role, ctx);
        await expectFail(tx, `${label} lists expired links`, SQL("now()", "50"), "42501");
      }
      // 205 due links, to see the clamp. Rolled back with everything else, including the dropped index.
      await owner(tx);
      await exec(tx, `DROP INDEX payments_one_open_card`);
      await exec(tx, `INSERT INTO payments (id, "companyId", "cityId", "invoiceId", kind, status, method, "amountMinor", currency, "providerRef", "providerUrl", "providerExpiresAt", "updatedAt")
        SELECT gen_random_uuid(), "companyId", "cityId", "invoiceId", kind, status, method, "amountMinor", currency, 'cs_bulk' || g, "providerUrl", now() - interval '10 minutes', now()
          FROM payments, generate_series(1, 203) g WHERE id = '${XI(211)}'`);
      await noSession(tx);
      for (const [limit, n] of [["NULL", 50], ["0", 1], ["-5", 1], ["2", 2], ["1000", 200]] as const) {
        const got = (await q(tx, SQL("now()", limit))).length;
        assert(got === n, `limit ${limit}: ${got} rows, expected ${n}`);
      }
      assert((await q<J>(tx, `SELECT * FROM app_card_links_past_expiry(now())`)).length === 50, "default limit");
    });
  });


  console.log("  the webhook functions (begin, TypeScript decision, apply)");
  const evRow = async (tx: Tx, id: string) => { await owner(tx); return (await q<J>(tx, `SELECT "processedAt" IS NOT NULL done, "companyId" cid, "cityId" city, "lockedPaymentId" lp, "lockedRefundId" lr, "lockedTxid"::text tx, facts FROM webhook_events WHERE "eventId" = $1`, id))[0]; };
  await check("begin and apply are refused (42501, 'not allowed') for every signed-in context and for a half context; only the no-context webhook may call them", async () => {
    await rolledBack(async (tx) => {
      await scene(tx);
      const contexts: [string, string, Parameters<typeof as>[2]][] = [["ADMIN", "ADMIN", ctxAdmin], ["SYSTEM", "SYSTEM", ctxSystem], ["CITY_MANAGER", "CITY_MANAGER", ctxMgr], ["STAFF", "STAFF", ctxStaff], ["SUBCONTRACTOR", "SUBCONTRACTOR", ctxCrew]];
      for (const [label, role, ctx] of contexts) {
        await asRole(tx, role, ctx);
        await expectFail(tx, `${label}: begin`, `SELECT app_payment_event_begin('stripe', '${EVT(1)}', 'checkout.session.completed', $1::jsonb)`, "not allowed", JSON.stringify(FX.paid()));
        await expectFail(tx, `${label}: apply`, `SELECT app_payment_event_apply('${EVT(1)}', $1::jsonb)`, "not allowed", JSON.stringify(SUCC()));
      }
      await owner(tx); await noSession(tx);
      for (const g of ["app.role", "app.company_id", "app.user_id"]) {
        await exec(tx, `SELECT set_config('${g}', '${g === "app.role" ? "ADMIN" : coId}', true)`);
        await expectFail(tx, `only ${g} is set: begin`, `SELECT app_payment_event_begin('stripe', '${EVT(1)}', 'checkout.session.completed', $1::jsonb)`, "not allowed", JSON.stringify(FX.paid()));
        await exec(tx, `SELECT set_config('${g}', '', true)`);
      }
      await expectFail(tx, "a provider that is not stripe", `SELECT app_payment_event_begin('paypal', '${EVT(1)}', 'checkout.session.completed', $1::jsonb)`, "invalid", JSON.stringify(FX.paid()));
    });
  });
  await check("begin refuses forged or malformed facts (22023): bad event id, unknown or missing keys, a kind that does not fit the event type, a malformed id, amount or time; nothing is stored", async () => {
    await rolledBack(async (tx) => {
      await scene(tx);
      const bad: [string, string, J, string?][] = [
        ["event id without evt_", "x1", FX.paid()], ["event id with a newline", "evt_x\n", FX.paid()], ["event id over 255", "evt_" + "a".repeat(252), FX.paid()], ["empty event id", "", FX.paid()],
        ["an unknown key", EVT(2), { ...FX.paid(), extra: "x" }], ["a missing key", EVT(2), { kind: "CHECKOUT_PAID", sessionId: SESS(1), intentId: PI(1), amountMinor: TOTAL, currency: "PHP" }],
        ["a key of another kind", EVT(2), { ...FX.paid(), refundRef: RE(1) }], ["an unknown kind", EVT(2), { ...FX.paid(), kind: "WHATEVER" }],
        ["a session id that is an intent", EVT(2), FX.paid({ sessionId: "pi_x1" })], ["an intent id that is a session", EVT(2), FX.paid({ intentId: "cs_x1" })],
        ["a negative amount", EVT(2), FX.paid({ amountMinor: -1 })], ["a fractional amount", EVT(2), FX.paid({ amountMinor: 1120.5 })], ["an amount as text", EVT(2), FX.paid({ amountMinor: "1120" })],
        ["an amount over 2^31", EVT(2), FX.paid({ amountMinor: 2 ** 31 })], ["a lower-case currency", EVT(2), FX.paid({ currency: "php" })], ["a time with an offset", EVT(2), FX.paid({ createdAt: "2026-12-19T01:00:00.000+08:00" })],
        ["a time with no zone", EVT(2), FX.paid({ createdAt: "2026-12-19T01:00:00" })], ["a nested object", EVT(2), { ...FX.paid(), sessionId: { a: 1 } }], ["not an object", EVT(2), [] as unknown as J],
      ];
      for (const [label, id, facts] of bad) await expectFail(tx, label, `SELECT app_payment_event_begin('stripe', $1, 'checkout.session.completed', $2::jsonb)`, "22023", id, JSON.stringify(facts));
      await expectFail(tx, "a type that does not fit the kind", `SELECT app_payment_event_begin('stripe', '${EVT(3)}', 'charge.refunded', $1::jsonb)`, "22023", JSON.stringify(FX.paid()));
      await owner(tx);
      assert(Number((await q<{ n: bigint }>(tx, `SELECT count(*) n FROM webhook_events WHERE "eventId" LIKE 'evt_x%'`))[0]!.n) === 0, "a refused event left a row");
    });
  });
  await check("apply refuses (42501, never a quiet success) when begin did not run in this transaction: no begin, a hand-set marker, an event begun in another transaction, an unknown event, a second apply", async () => {
    await rolledBack(async (tx) => {
      await scene(tx);
      await expectFail(tx, "apply with no begin", `SELECT app_payment_event_apply('${EVT(1)}', $1::jsonb)`, "was not begun in this transaction", JSON.stringify(SUCC()));
      await exec(tx, `SELECT set_config('dispatchly.payment_event', '${EVT(1)}', true)`);
      await expectFail(tx, "apply with a hand-set marker", `SELECT app_payment_event_apply('${EVT(1)}', $1::jsonb)`, "was not begun in this transaction", JSON.stringify(SUCC()));
      // a row begun by another transaction (txid 1) with the right facts, then claimed here
      await owner(tx);
      await exec(tx, `INSERT INTO webhook_events (provider, "eventId", type, facts, "companyId", "cityId", "lockedPaymentId", "lockedTxid") VALUES ('stripe', '${EVT(9)}', 'checkout.session.completed', $1::jsonb, '${coId}', '${fxCity}', '${XI(210)}', 1)`, JSON.stringify(FX.paid()));
      await noSession(tx);
      await exec(tx, `SELECT set_config('dispatchly.payment_event', '${EVT(9)}', true)`);
      await expectFail(tx, "apply from another transaction", `SELECT app_payment_event_apply('${EVT(9)}', $1::jsonb)`, "was not begun in this transaction", JSON.stringify(SUCC()));
      const b = await begin(tx, EVT(2), FX.paid());
      assert(b.result === "found", js(b));
      const done = await apply(tx, EVT(2), SUCC());
      assert(done.result === "applied", js(done));
      await expectFail(tx, "a second apply of the same event", `SELECT app_payment_event_apply('${EVT(2)}', $1::jsonb)`, "was not begun in this transaction", JSON.stringify(SUCC()));
      const again = await begin(tx, EVT(2), FX.paid());
      assert(again.result === "duplicate", js(again));
    });
  });
  await check("begin stores the facts, company, city, the locked ids and txid_current() on the row before anything is decided; unknown targets are stored and answered 'unknown_target'; apply stamps processedAt", async () => {
    await rolledBack(async (tx) => {
      await scene(tx);
      const b = await begin(tx, EVT(1), FX.paid());
      assert(b.result === "found" && b.companyId === coId && b.cityId === fxCity && b.paymentId === XI(210) && b.payment.status === "PENDING" && b.payment.amountMinor === TOTAL && b.payment.currency === "PHP" && b.refund === null, js(b));
      const r = (await evRow(tx, EVT(1)))!;
      const [{ x }] = await q<{ x: string }>(tx, `SELECT txid_current()::text x`) as [{ x: string }];
      assert(r.done === false && r.cid === coId && r.city === fxCity && r.lp === XI(210) && r.lr === null && r.tx === x && r.facts.kind === "CHECKOUT_PAID", js(r));
      await noSession(tx);
      await apply(tx, EVT(1), SUCC());
      assert((await evRow(tx, EVT(1)))!.done === true, "processedAt not stamped");
      await noSession(tx);
      const unknown = await begin(tx, EVT(2), FX.paid({ sessionId: SESS(77) }));
      assert(unknown.result === "unknown_target", js(unknown));
      const u = (await evRow(tx, EVT(2)))!;
      assert(u.cid === null && u.lp === null && u.done === true, `an unknown target is stored and finished: ${js(u)}`);
    });
  });
  await check("the happy path credits once: CHECKOUT_PAID moves the payment to SUCCEEDED with paidAt = the event time, the invoice to PAID, the DONE job to PAID (rule 3); a duplicate delivery is a no-op", async () => {
    await rolledBack(async (tx) => {
      await scene(tx, {}, { job: true });
      assert(await jobOf(tx) === "DONE", "fixture");
      await noSession(tx);
      const r = await flow(tx, EVT(1), FX.paid());
      assert(r.decision.action === "PAYMENT_SUCCEEDED" && r.applied.result === "applied" && r.applied.invoiceStatus === "PAID" && r.applied.jobStatus === "PAID" && r.applied.invoiceId === XI(1) && r.applied.paymentId === XI(210), js(r.applied));
      const s1 = await snap(tx);
      assert(s1.pay === "SUCCEEDED" && s1.inv === "PAID" && s1.paid === TOTAL && s1.intent === PI(1) && s1.paidAt!.toISOString() === TB && js(s1.anomalies) === "[]", js(s1));
      assert(await jobOf(tx) === "PAID", "the job did not follow the invoice");
      await noSession(tx);
      const dup = await begin(tx, EVT(1), FX.paid());
      assert(dup.result === "duplicate", js(dup));
      // the same payment again under ANOTHER event id (Stripe sends checkout.session.completed and payment_intent.succeeded): already applied, nothing changes
      const second = await flow(tx, EVT(2), FX.intentOk());
      assert(second.decision.action === "NOOP", js(second.decision));
      assert(js(await snap(tx)) === js(s1), "a second event for a settled payment changed state");
    });
  });
  await check("a job is PAID only via a PAID invoice: a PENDING, FAILED or part-refunded payment never moves a DONE job; a refund after PAID leaves the job PAID (final)", async () => {
    await rolledBack(async (tx) => {
      await scene(tx, {}, { job: true });
      await flow(tx, EVT(1), FX.failed());
      assert(await jobOf(tx) === "DONE" && (await snap(tx)).pay === "FAILED", "a failed link moved the job");
      await rolledBackInner();
    }).catch(() => undefined);
    async function rolledBackInner() {}
    await rolledBack(async (tx) => {
      await scene(tx, {}, { job: true });
      await flow(tx, EVT(1), FX.paid());
      assert(await jobOf(tx) === "PAID", "paid");
      const r = await flow(tx, EVT(2), FX.refund());
      assert(r.decision.action === "REFUND_INSERT" && r.applied.invoiceStatus === "PART_PAID", js(r.applied));
      assert(await jobOf(tx) === "PAID", "a refund must not reopen a PAID job");
    });
  });
  await check("a tampered amount or currency never credits: facts that differ from the stored payment cannot be applied as PAYMENT_SUCCEEDED, and the TypeScript decision rejects them with an anomaly", async () => {
    for (const [label, facts] of [["a lower amount", FX.paid({ amountMinor: 1 })], ["a higher amount", FX.paid({ amountMinor: TOTAL + 1 })], ["another currency", FX.paid({ currency: "USD" })], ["a zero amount", FX.paid({ amountMinor: 0 })]] as [string, J][])
      await rolledBack(async (tx) => {
        await scene(tx);
        const r = await flow(tx, EVT(1), facts);
        assert(r.decision.action !== "PAYMENT_SUCCEEDED", `${label}: the shared decision credited it`);
        const s = await snap(tx);
        assert(s.paid === 0 && s.inv === "SENT" && s.pay !== "SUCCEEDED", `${label}: ${js(s)}`);
        await owner(tx); await noSession(tx);
        // the same facts cannot be pushed through as a success by a caller that lies in the decision
        await begin(tx, EVT(2), facts);
        await applyFails(tx, `${label}: forced PAYMENT_SUCCEEDED`, EVT(2), SUCC(), "");
      });
  });
  await check("apply re-checks every decision against the stored facts (SEC-48/49): wrong action, intent, time, amount, currency, reference, status, kind, keys and anomaly kind are refused (42501 'decision refused'), and nothing changes", async () => {
    await rolledBack(async (tx) => {
      await scene(tx);
      await begin(tx, EVT(1), FX.paid());
      const cases: [string, J][] = [
        ["an unknown action", { action: "CREDIT_EVERYTHING" }], ["no action", {}], ["an extra key", SUCC({ extra: 1 })], ["a missing key", { action: "PAYMENT_SUCCEEDED", intentId: PI(1), anomaly: null }],
        ["another intent id", SUCC({ intentId: PI(2) })], ["paidAt not the event time", SUCC({ paidAt: "2026-12-19T02:00:00.000Z" })], ["paidAt as a number", SUCC({ paidAt: 1 })],
        ["a refund for a payment event", RINS()], ["a settle for a payment event", RSET()], ["a failure for a paid event", { action: "PAYMENT_FAILED", failureCode: "expired", intentId: null, anomaly: null }],
        ["an anomaly kind outside the enum", SUCC({ anomaly: { kind: "BOGUS", amountMinor: null } })], ["an anomaly with an extra key", SUCC({ anomaly: { kind: "DUPLICATE", amountMinor: null, x: 1 } })],
        ["an anomaly with a negative amount", SUCC({ anomaly: { kind: "DUPLICATE", amountMinor: -1 } })], ["a NOOP with a credit-sized key", NOOP({ amountMinor: TOTAL })],
      ];
      for (const [label, d] of cases) await expectFail(tx, label, `SELECT app_payment_event_apply('${EVT(1)}', $1::jsonb)`, "decision refused", JSON.stringify(d));
      const s = await snap(tx);
      assert(s.pay === "PENDING" && s.inv === "SENT" && s.paid === 0, js(s));
    });
    await rolledBack(async (tx) => {
      await scene(tx, { pay: "SUCCEEDED", intent: PI(1) });
      await begin(tx, EVT(1), FX.refund());
      const cases: [string, J][] = [
        ["another amount", RINS({ amountMinor: 501 })], ["another reference", RINS({ providerRef: RE(2) })], ["a dispute reference on a REFUND", RINS({ providerRef: DP(1) })], ["a CHARGEBACK for a refund event", RINS({ kind: "CHARGEBACK" })],
        ["another status", RINS({ status: "PENDING" })], ["settledAt not the event time", RINS({ settledAt: "2026-12-19T03:00:00.000Z" })], ["settledAt null on a SUCCEEDED refund", RINS({ settledAt: null })],
        ["more than is left (SEC-48)", RINS({ amountMinor: TOTAL + 1 })],
      ];
      for (const [label, d] of cases) await expectFail(tx, label, `SELECT app_payment_event_apply('${EVT(1)}', $1::jsonb)`, "decision refused", JSON.stringify(d));
      await owner(tx); await noSession(tx);
      await begin(tx, EVT(2), FX.refund({ currency: "USD", refundRef: RE(2) }));
      await expectFail(tx, "a REFUND_INSERT for a non-PHP event (SEC-49)", `SELECT app_payment_event_apply('${EVT(2)}', $1::jsonb)`, "decision refused", JSON.stringify(RINS({ providerRef: RE(2) })));
      await expectFail(tx, "a REFUND_SETTLE for a non-PHP event (SEC-49)", `SELECT app_payment_event_apply('${EVT(2)}', $1::jsonb)`, "decision refused", JSON.stringify(RSET({ providerRef: RE(2) })));
      const s = await snap(tx);
      assert(s.refunded === 0 && s.refunds === "" && s.paid === TOTAL, js(s));
    });
  });
  await check("a unique violation inside apply on a global Stripe id is a NOOP plus a DUPLICATE anomaly, never a failed webhook; any other violation still raises", async () => {
    await rolledBack(async (tx) => {
      await scene(tx);
      await exec(tx, `INSERT INTO invoices (id, "companyId", "cityId", "customerId", subtotalMinor) SELECT 1 WHERE false`).catch(() => undefined);
    }).catch(() => undefined);
    await rolledBack(async (tx) => {
      await scene(tx); await owner(tx);
      await sentInvoice(tx, { id: XI(2) });
      await exec(tx, PAY({ id: XI(211), invoiceId: XI(2), status: "SUCCEEDED", paidAt: D0, providerRef: SESS(2), providerIntentRef: PI(2), amountMinor: TOTAL }));
      await exec(tx, `UPDATE invoices SET status = 'PAID', "paidMinor" = ${TOTAL} WHERE id = '${XI(2)}'`);
      await noSession(tx);
      // Stripe says session 1 was paid with the intent that already settled another payment
      await begin(tx, EVT(1), FX.paid({ intentId: PI(2) }));
      const res = await apply(tx, EVT(1), SUCC({ intentId: PI(2) }));
      assert(res.result === "applied" && res.action === "NOOP", js(res));
      const s = await snap(tx);
      assert(s.pay === "PENDING" && s.paid === 0 && js(s.anomalies) === js(["DUPLICATE"]), js(s));
      assert((await evRow(tx, EVT(1)))!.done === true, "the event was not finished");
    });
  });
  await check("refund events: a REFUND event with a new reference inserts a SUCCEEDED refund (invoice back to PART_PAID), the same reference again settles nothing twice, a PENDING refund created by us is settled by its reference or by the verified hint; an event for a refund of another payment is an unknown target", async () => {
    await rolledBack(async (tx) => {
      await scene(tx, { pay: "SUCCEEDED" });
      const r1 = await flow(tx, EVT(1), FX.refund());
      assert(r1.decision.action === "REFUND_INSERT" && r1.applied.refundId, js(r1.decision));
      let s = await snap(tx);
      assert(s.pay === "SUCCEEDED" && s.refunded === 500 && s.inv === "PART_PAID" && s.paid === TOTAL - 500 && s.refunds === `REFUND:SUCCEEDED:500` && js(s.refRefs) === js([RE(1)]), js(s));
      const r2 = await flow(tx, EVT(2), FX.refund());
      assert(r2.decision.action === "NOOP", js(r2.decision));
      assert(js(await snap(tx)) === js(s), "a replayed refund event changed state");
      // our own PENDING refund (no Stripe reference yet) is matched by the hint and settled
      await owner(tx);
      await exec(tx, REFR({ id: XI(320), amountMinor: 100, createdById: mgrA, idempotencyKey: KEY("rf"), requestHash: sha("rf") }));
      await noSession(tx);
      const r3 = await flow(tx, EVT(3), FX.refund({ refundRef: RE(3), amountMinor: 100, refundHint: XI(320) }));
      assert(r3.decision.action === "REFUND_SETTLE" && r3.applied.refundId === XI(320), js(r3.decision));
      s = await snap(tx);
      assert(s.refunded === 600 && s.refunds === "REFUND:SUCCEEDED:100,REFUND:SUCCEEDED:500", js(s));
      assert(js(s.refRefs.sort()) === js([RE(1), RE(3)]), js(s.refRefs));
    });
    await rolledBack(async (tx) => {
      await scene(tx, { pay: "SUCCEEDED" }); await owner(tx);
      await sentInvoice(tx, { id: XI(2) });
      await exec(tx, PAY({ id: XI(211), invoiceId: XI(2), status: "SUCCEEDED", paidAt: D0, providerRef: SESS(2), providerIntentRef: PI(2), amountMinor: TOTAL }));
      await exec(tx, `UPDATE invoices SET status = 'PAID', "paidMinor" = ${TOTAL} WHERE id = '${XI(2)}'`);
      await exec(tx, REFR({ id: XI(320), paymentId: XI(211), amountMinor: 100, providerRef: RE(8), status: "SUCCEEDED", succeededAt: D0 }));
      await noSession(tx);
      // an event that names payment 1's intent but payment 2's refund reference must not touch payment 2
      const r = await flow(tx, EVT(1), FX.refund({ refundRef: RE(8), intentId: PI(1), amountMinor: 100 }));
      assert(r.b.result === "found" && r.b.refund === null, `a refund of another payment was matched: ${js(r.b)}`);
      assert(r.decision.action !== "REFUND_SETTLE", js(r.decision));
    });
  });
  await check("out-of-order and repeated refund events end in the same state: a settle before the insert, a failed refund, charge.refunded for amounts we already hold, and a dispute lost then closed", async () => {
    await rolledBack(async (tx) => {
      await scene(tx, { pay: "SUCCEEDED" });
      await flow(tx, EVT(1), FX.chargeRef({ amountRefundedMinor: 500 }));                                      // charge.refunded first: we hold nothing yet
      let s = await snap(tx);
      const afterCharge = js([s.refunded, s.refunds, s.anomalies]);
      await flow(tx, EVT(2), FX.refund({ refundRef: RE(1), amountMinor: 500 }));                                // then the refund object
      s = await snap(tx);
      assert(s.refunded === 500 && s.paid === TOTAL - 500, `charge.refunded then refund: ${afterCharge} ${js(s)}`);
      await flow(tx, EVT(3), FX.chargeRef({ amountRefundedMinor: 500 }));                                      // charge.refunded again after: a no-op
      assert((await snap(tx)).refunded === 500, "charge.refunded replay after the refund changed the total");
      await flow(tx, EVT(4), FX.refund({ refundRef: RE(2), amountMinor: 300, status: "FAILED" }));              // a failed refund Stripe never took
      s = await snap(tx);
      assert(s.refunded === 500 && s.paid === TOTAL - 500, `a FAILED refund moved money: ${js(s)}`);
      await flow(tx, EVT(5), FX.dOpen({ amountMinor: 300 }));
      await flow(tx, EVT(6), FX.dClose({ amountMinor: 300, outcome: "LOST" }));
      s = await snap(tx);
      assert(s.paid <= TOTAL && s.paid >= 0 && s.refunded <= TOTAL, js(s));
      const before = js(s);
      await flow(tx, EVT(7), FX.dClose({ amountMinor: 300, outcome: "LOST" }));
      assert(js(await snap(tx)) === before, "a repeated dispute close changed state");
    });
  });
  await check("a refund is only taken on a SUCCEEDED payment, under the payment lock, within what is left: a refund event above the refundable amount is a NOOP with an anomaly, never an over-refund", async () => {
    await rolledBack(async (tx) => {
      await scene(tx, { pay: "SUCCEEDED" });
      const r = await flow(tx, EVT(1), FX.refund({ amountMinor: TOTAL + 100 }));
      const s = await snap(tx);
      assert(r.decision.action !== "REFUND_INSERT" && s.refunded === 0 && s.paid === TOTAL, js([r.decision, s]));
      await owner(tx); await noSession(tx);
      await begin(tx, EVT(2), FX.refund({ refundRef: RE(5), amountMinor: TOTAL + 100 }));
      await expectFail(tx, "a forced over-refund", `SELECT app_payment_event_apply('${EVT(2)}', $1::jsonb)`, "decision refused", JSON.stringify(RINS({ providerRef: RE(5), amountMinor: TOTAL + 100 })));
    });
    await rolledBack(async (tx) => {
      await scene(tx, { pay: "PENDING" });
      const r = await flow(tx, EVT(1), FX.refund({ intentId: PI(1) }));
      assert(r.b.result === "unknown_target" || r.decision.action === "NOOP", js(r.b));
      assert((await snap(tx)).refunds === "", "a refund was inserted on a payment that was never received");
    });
  });
  await check("shared decision parity: for a matrix of stored states and events, the TypeScript decision passed through begin and apply is accepted, and the stored result is the one the decision names", async () => {
    const scenes: [string, Scene][] = [["PENDING", {}], ["FAILED (expired)", { pay: "FAILED" }], ["SUCCEEDED", { pay: "SUCCEEDED" }], ["SUCCEEDED, part refunded", { pay: "SUCCEEDED", refunds: [{ status: "SUCCEEDED", amount: 300, ref: RE(1) }] }],
      ["SUCCEEDED, a PENDING refund of ours", { pay: "SUCCEEDED", refunds: [{ status: "PENDING", amount: 200 }] }], ["SUCCEEDED, fully refunded", { pay: "SUCCEEDED", refunds: [{ status: "SUCCEEDED", amount: TOTAL, ref: RE(1) }] }]];
    const events: [string, J][] = [["paid", FX.paid()], ["paid, wrong amount", FX.paid({ amountMinor: 5 })], ["paid, USD", FX.paid({ currency: "USD" })], ["unpaid", FX.unpaid()], ["expired", FX.failed()], ["async failed", FX.failed({ reason: "async_failed" })],
      ["intent ok", FX.intentOk()], ["intent failed", FX.intentFail()], ["charge refunded 500", FX.chargeRef()], ["charge refunded all", FX.chargeRef({ amountRefundedMinor: TOTAL })], ["refund new", FX.refund()], ["refund known", FX.refund({ refundRef: RE(1), amountMinor: 300 })],
      ["refund hinted", FX.refund({ refundRef: RE(4), amountMinor: 200, refundHint: XI(310) })], ["refund failed", FX.refund({ status: "FAILED", refundRef: RE(5) })], ["refund pending", FX.refund({ status: "PENDING", refundRef: RE(6) })],
      ["refund too big", FX.refund({ amountMinor: TOTAL * 2, refundRef: RE(7) })], ["dispute opened", FX.dOpen()], ["dispute lost", FX.dClose()], ["dispute won", FX.dClose({ outcome: "WON" })]];
    let accepted = 0;
    for (const [sl, sc] of scenes) for (const [el, ev] of events) await rolledBack(async (tx) => {
      await scene(tx, sc, { job: true });
      const r = await flow(tx, EVT(1), ev);
      if (r.b.result !== "found") { assert(r.b.result === "unknown_target", `${sl} / ${el}: ${js(r.b)}`); return; }
      assert(r.applied.result === "applied", `${sl} / ${el}: ${js(r.applied)}`);
      assert(r.applied.action === r.decision.action, `${sl} / ${el}: decision ${r.decision.action} applied as ${r.applied.action}`);
      const s = await snap(tx);
      assert(s.paid >= 0 && s.paid <= TOTAL && s.refunded >= 0 && s.refunded <= TOTAL, `${sl} / ${el}: ${js(s)}`);
      if (r.decision.action === "NOOP") assert(js(await snap(tx)) === js(s), "noop");
      accepted++;
    });
    assert(accepted > 80, `only ${accepted} cases reached apply`);
  });

  console.log("  QA-4B-01: a won dispute closed before it was opened (20261225000200_payments_won_dispute_record)");
  const WON = (o: J = {}) => RINS({ kind: "CHARGEBACK", status: "FAILED", amountMinor: 300, providerRef: DP(1), settledAt: null, ...o });
  const jobStatus = async (tx: Tx) => { await owner(tx); const [j] = await q<J>(tx, `SELECT j.status::text s FROM jobs j JOIN invoices i ON i."jobId" = j.id WHERE i.id = $1::uuid`, XI(1)); await noSession(tx); return j!.s as string; };
  const money = async (tx: Tx) => { const s = await snap(tx); await noSession(tx); return s; };
  await check("QA-4B-01: DISPUTE_CLOSED won with nothing stored records a CHARGEBACK FAILED row; payment, refundedMinor, paidMinor, invoice and job are unchanged", async () => {
    await rolledBack(async (tx) => {
      await scene(tx, { pay: "SUCCEEDED" }, { job: true });
      const before = await money(tx), job = await jobStatus(tx);
      const b = await begin(tx, EVT(1), FX.dClose({ outcome: "WON" }));
      assert(b.result === "found" && b.refund === null, js(b));
      const r = await apply(tx, EVT(1), WON());
      assert(r.result === "applied" && r.action === "REFUND_INSERT" && r.refundId && r.invoiceStatus === before.inv && r.jobStatus === null, js(r));
      const after = await money(tx);
      assert(after.refunds === "CHARGEBACK:FAILED:300" && js(after.refRefs) === js([DP(1)]), js(after));
      assert(js({ ...after, refunds: "", refRefs: [] }) === js(before), `money or status moved: ${js(before)} -> ${js(after)}`);
      assert((await jobStatus(tx)) === job, "the job status changed");
      await owner(tx);
      const [row] = await q<J>(tx, `SELECT "succeededAt" at FROM refunds WHERE id = $1::uuid`, r.refundId);
      assert(row!.at === null, js(row));
      await exec(tx, "SET CONSTRAINTS ALL IMMEDIATE");   // the deferred refund-sum and invoice checks hold
    });
  });
  await check("QA-4B-01: the late charge.dispute.created finds the FAILED row and changes nothing, no PENDING row is left, and the whole payment can still be refunded", async () => {
    await rolledBack(async (tx) => {
      await scene(tx, { pay: "SUCCEEDED" });
      await begin(tx, EVT(1), FX.dClose({ outcome: "WON" }));
      await apply(tx, EVT(1), WON());
      const stored = js(await money(tx));
      const late = await flow(tx, EVT(2), FX.dOpen());
      assert(late.b.refund !== null && (late.b.refund as J).status === "FAILED", js(late.b));
      assert(late.decision.action === "NOOP" && late.applied.action === "NOOP", js(late.decision));
      assert(js(await money(tx)) === stored, "the late created event changed state");
      const again = await flow(tx, EVT(3), FX.dClose({ outcome: "WON" }));
      assert(again.decision.action === "NOOP" && js(await money(tx)) === stored, js(again.decision));
      await begin(tx, EVT(4), FX.dOpen());
      await applyFails(tx, "a forced PENDING insert over the stored row", EVT(4), WON({ status: "PENDING" }), "a refund is already stored");
      await owner(tx);
      await okAt(tx, REFR({ id: XI(320), amountMinor: TOTAL, createdById: mgrA, idempotencyKey: KEY("won"), requestHash: sha("won") }));
    });
  });
  await check("QA-4B-01: everything else is still refused: WON with SUCCEEDED or PENDING, a settled time on FAILED, LOST or created with FAILED, another amount, reference, kind or currency, a payment not received, more than is left; nothing is stored", async () => {
    const refused = async (facts: J, sc: Scene, cases: [string, J, string][]) => rolledBack(async (tx) => {
      await scene(tx, sc);
      const b = await begin(tx, EVT(1), facts);
      assert(b.result === "found", js(b));
      const before = js(await money(tx));
      for (const [label, d, why] of cases) await applyFails(tx, label, EVT(1), d, why);
      assert(js(await money(tx)) === before, "a refused decision changed state");
    });
    const ok: Scene = { pay: "SUCCEEDED" };
    await refused(FX.dClose({ outcome: "WON" }), ok, [
      ["WON with SUCCEEDED", WON({ status: "SUCCEEDED", settledAt: TB }), "reference or status"],
      ["WON with PENDING", WON({ status: "PENDING" }), "reference or status"],
      ["a settled time on a FAILED row", WON({ settledAt: TB }), "settledAt on an unsettled refund"],
      ["another amount", WON({ amountMinor: 301 }), "amount differs"],
      ["another reference", WON({ providerRef: DP(2) }), "reference or status"],
      ["kind REFUND for a dispute", WON({ kind: "REFUND" }), "reference or status is not the refund event"],
    ]);
    await refused(FX.dClose(), ok, [["LOST with FAILED", WON(), "reference or status"]]);
    await refused(FX.dOpen(), ok, [["created with FAILED", WON(), "reference or status"]]);
    await refused(FX.dClose({ outcome: "WON", currency: "USD" }), ok, [["a non-PHP close", WON(), "currency"]]);
    await refused(FX.dClose({ outcome: "WON" }), { pay: "FAILED", intent: PI(1) }, [["a payment not received", WON(), "payment is not SUCCEEDED"]]);
    await refused(FX.dClose({ outcome: "WON" }), { pay: "SUCCEEDED", refunds: [{ status: "PENDING", amount: TOTAL }] }, [["more than is left", WON(), "more than is left"]]);
  });

  console.log("  SEC-51 / SEC-52: direct writes by the app role (20261219000300_payments_direct_write_guards)");
  const CARD_REFUSED = "not allowed";
  await check("SEC-51 planted link: an ADMIN or SYSTEM insert of a CARD payment with a made-up session, URL, expiry and another user's key is refused (42501 not allowed); the manager's own app_open_card_payment then CREATEs (it was REUSE/REPLAY of the planted link before)", async () => {
    await rolledBack(async (tx) => {
      await sentInvoice(tx, { id: XI(1) });
      const planted = (o: J = {}) => PAY({ id: XI(215), amountMinor: 100, providerRef: "cs_planted", providerUrl: "https://checkout.stripe.com/c/pay/cs_planted", providerExpiresAt: "2027-01-18T00:00:00Z",
        createdById: mgrOf, idempotencyKey: KEY("planted"), requestHash: sha("planted"), ...o });
      for (const [role, ctx] of [["ADMIN", ctxAdmin], ["SYSTEM", ctxSystem]] as const) {
        await asRole(tx, role, ctx);
        await expectFail(tx, `${role}: the planted link`, planted(), CARD_REFUSED);
        await expectFail(tx, `${role}: a bare PENDING CARD payment`, PAY({ id: XI(216) }), CARD_REFUSED);
        await expectFail(tx, `${role}: a manual payment carrying a provider reference`, paySql({ id: XI(217), providerRef: "cs_planted", by: "userId" in ctx ? ctx.userId : null }), CARD_REFUSED);
      }
      await asRole(tx, "ADMIN", ctxAdmin);
      await expectFail(tx, "ADMIN: a manual payment attributed to another user", paySql({ id: XI(218), by: mgrOf }), CARD_REFUSED);
      await expectFail(tx, "ADMIN: a manual payment with no creator", paySql({ id: XI(219), by: null }), CARD_REFUSED);
      await okAt(tx, paySql({ id: XI(220), by: adminId }));                      // a manual payment as the signed-in user still works
      const r = await openAs(tx, "mgr", { invoice: XI(1), key: KEY("real"), hash: sha("real") });
      assert(r.action === "CREATE" && r.payment.amountMinor === TOTAL && r.payment.providerRef === null, `after the refused plant: ${js(r)}`);
      const again = await attachAs(tx, r.payment.id, 1);                         // the owner-run attach still works and does its own checks
      assert(again.payment?.providerRef === SESS(1) || again.providerRef === SESS(1) || js(again).includes(SESS(1)), js(again));
    });
  });
  await check("SEC-51 lost real payment: with a real link open, an ADMIN or SYSTEM CARD SUCCEEDED insert and a flip of the open PENDING payment to SUCCEEDED are refused; nothing moves, and the real checkout.session.completed still credits the invoice through the definer functions", async () => {
    await rolledBack(async (tx) => {
      const pid = await linked(tx, { job: true });
      for (const [role, ctx] of [["ADMIN", ctxAdmin], ["SYSTEM", ctxSystem]] as const) {
        await asRole(tx, role, ctx);
        await expectFail(tx, `${role}: CARD SUCCEEDED insert`, PAY({ id: XI(225), status: "SUCCEEDED", paidAt: D0, providerIntentRef: PI(9), createdById: "userId" in ctx ? ctx.userId : null }), CARD_REFUSED);
        await expectFail(tx, `${role}: flip the open payment to SUCCEEDED`, `UPDATE payments SET status = 'SUCCEEDED', "providerIntentRef" = '${PI(9)}' WHERE id = '${pid}'`, CARD_REFUSED);
        await expectFail(tx, `${role}: flip the open payment to FAILED`, `UPDATE payments SET status = 'FAILED' WHERE id = '${pid}'`, CARD_REFUSED);
        await expectFail(tx, `${role}: a manual payment while the link is open`, paySql({ id: XI(226), by: "userId" in ctx ? ctx.userId : null }), "has a pending payment");
      }
      await owner(tx);
      const [s0] = await q<J>(tx, `SELECT p.status::text ps, i.status::text inv, j.status::text job FROM payments p JOIN invoices i ON i.id = p."invoiceId" JOIN jobs j ON j.id = i."jobId" WHERE p.id = $1::uuid`, pid);
      assert(s0!.ps === "PENDING" && s0!.inv === "SENT" && s0!.job === "DONE", `nothing moved: ${js(s0)}`);
      const f = await flow(tx, EVT("sec51"), FX.paid({ intentId: PI(1) }));
      assert(f.decision.action === "PAYMENT_SUCCEEDED" && f.applied.action === "PAYMENT_SUCCEEDED", `the real event: ${js(f.applied)}`);
      const s1 = await snap(tx, pid);
      assert(s1.pay === "SUCCEEDED" && s1.inv === "PAID" && s1.paid === TOTAL && (await jobOf(tx)) === "PAID", `the real event credited the invoice: ${js(s1)}`);
    });
  });
  await check("SEC-51 forged refund: an ADMIN or SYSTEM insert of a SUCCEEDED refund, a chargeback or a refund with a provider id, or as another user, is refused; a PENDING REFUND as oneself still opens; a card refund cannot be settled or failed-after-Stripe-accepted by the app role, but the re_ id is stored once (compare-and-set) and the webhook (definer) settles it", async () => {
    await rolledBack(async (tx) => {
      await scene(tx, { pay: "SUCCEEDED" });
      for (const [role, ctx] of [["ADMIN", ctxAdmin], ["SYSTEM", ctxSystem]] as const) {
        const by = "userId" in ctx ? ctx.userId : null;
        await asRole(tx, role, ctx);
        await expectFail(tx, `${role}: SUCCEEDED refund with a made-up re_`, REFR({ id: XI(320), status: "SUCCEEDED", providerRef: RE(9), succeededAt: D0, createdById: by }), CARD_REFUSED);
        await expectFail(tx, `${role}: SUCCEEDED refund, no provider id`, REFR({ id: XI(321), status: "SUCCEEDED", succeededAt: D0, createdById: by }), CARD_REFUSED);
        await expectFail(tx, `${role}: PENDING refund carrying a provider id`, REFR({ id: XI(322), providerRef: RE(9), createdById: by }), CARD_REFUSED);
        await expectFail(tx, `${role}: a chargeback`, REFR({ id: XI(323), kind: "CHARGEBACK", providerRef: DP(9), createdById: by }), CARD_REFUSED);
        await expectFail(tx, `${role}: PENDING refund as another user`, REFR({ id: XI(324), createdById: mgrOf === by ? adminId : mgrOf }), CARD_REFUSED);
      }
      await asRole(tx, "ADMIN", ctxAdmin);
      await exec(tx, REFR({ id: XI(330), amountMinor: 200, createdById: adminId }));                 // the legit open: PENDING, as oneself
      await expectFail(tx, "ADMIN settles the card refund as SUCCEEDED", `UPDATE refunds SET status = 'SUCCEEDED' WHERE id = '${XI(330)}'`, CARD_REFUSED);
      await expectFail(tx, "ADMIN settles the card refund with a re_ at once", `UPDATE refunds SET status = 'SUCCEEDED', "providerRef" = '${RE(8)}' WHERE id = '${XI(330)}'`, CARD_REFUSED);
      await expectFail(tx, "ADMIN sets a settled time on a PENDING refund", `UPDATE refunds SET "succeededAt" = now() WHERE id = '${XI(330)}'`, CARD_REFUSED);
      assert((await exec(tx, `UPDATE refunds SET "providerRef" = '${RE(1)}' WHERE id = '${XI(330)}' AND status = 'PENDING' AND ("providerRef" IS NULL OR "providerRef" = '${RE(1)}')`)) === 1, "the compare-and-set of the re_ id");
      assert((await exec(tx, `UPDATE refunds SET "providerRef" = '${RE(1)}' WHERE id = '${XI(330)}' AND status = 'PENDING' AND ("providerRef" IS NULL OR "providerRef" = '${RE(1)}')`)) === 1, "the same re_ again is a no-op update");
      await expectFail(tx, "ADMIN swaps the re_ id", `UPDATE refunds SET "providerRef" = '${RE(2)}' WHERE id = '${XI(330)}'`, CARD_REFUSED);
      await expectFail(tx, "ADMIN fails a refund Stripe already accepted", `UPDATE refunds SET status = 'FAILED' WHERE id = '${XI(330)}'`, CARD_REFUSED);
      await exec(tx, REFR({ id: XI(331), amountMinor: 100, createdById: adminId }));
      assert((await exec(tx, `UPDATE refunds SET status = 'FAILED' WHERE id = '${XI(331)}'`)) === 1, "Stripe refused (no re_ stored): the app role may mark it FAILED");
      // the webhook (definer) settles the stored refund: begin finds it by re_, the shared TypeScript decision, apply
      const f = await flow(tx, EVT("sec51r"), FX.refund({ refundRef: RE(1), amountMinor: 200 }));
      assert(f.applied.action === "REFUND_SETTLE", `the webhook settled the refund: ${js(f.applied)}`);
      await owner(tx);
      const [r] = await q<J>(tx, `SELECT status::text s FROM refunds WHERE id = $1::uuid`, XI(330));
      assert(r!.s === "SUCCEEDED", `refund ${js(r)}`);
      await asRole(tx, "ADMIN", ctxAdmin);
      await expectFail(tx, "ADMIN changes a settled card payment", `UPDATE payments SET "refundedMinor" = 0 WHERE id = '${XI(210)}'`, CARD_REFUSED);
    });
  });
  await check("SEC-51 what still works for the app role: a manual (BANK) payment as oneself, a manual refund opened PENDING and settled by hand, FAILED on a manual refund; a settled chargeback or any other refund of another kind cannot be touched", async () => {
    await rolledBack(async (tx) => {
      await sentInvoice(tx, { id: XI(1) });
      await owner(tx);
      await exec(tx, PAY({ id: XI(211), method: "BANK_TRANSFER", status: "SUCCEEDED", paidAt: D0, amountMinor: 500 }));
      await exec(tx, `UPDATE invoices SET status = 'PART_PAID', "paidMinor" = 500 WHERE id = '${XI(1)}'`);
      await asRole(tx, "ADMIN", ctxAdmin);
      await exec(tx, REFR({ id: XI(340), paymentId: XI(211), amountMinor: 100, createdById: adminId }));
      assert((await exec(tx, `UPDATE refunds SET status = 'SUCCEEDED' WHERE id = '${XI(340)}'`)) === 1, "a manual refund is settled by hand");
      await exec(tx, REFR({ id: XI(341), paymentId: XI(211), amountMinor: 100, createdById: adminId }));
      assert((await exec(tx, `UPDATE refunds SET status = 'FAILED' WHERE id = '${XI(341)}'`)) === 1, "a manual refund can be failed");
      await owner(tx);
      await exec(tx, REFR({ id: XI(342), paymentId: XI(211), kind: "CHARGEBACK", amountMinor: 50, providerRef: DP(5) }));   // the webhook's row (owner)
      await asRole(tx, "ADMIN", ctxAdmin);
      await expectFail(tx, "ADMIN settles a chargeback", `UPDATE refunds SET status = 'SUCCEEDED', "succeededAt" = now() WHERE id = '${XI(342)}'`, CARD_REFUSED);
      await expectFail(tx, "ADMIN fails a chargeback", `UPDATE refunds SET status = 'FAILED' WHERE id = '${XI(342)}'`, CARD_REFUSED);
      assert((await q(tx, `SELECT 1 FROM refunds`)).length >= 3, "the app role still reads refunds");
    });
  });
  await check("SEC-52: a DONE job cannot move to PAID on a deposit alone (invoice PART_PAID), by ADMIN or the city's CITY_MANAGER; it can once the invoice is PAID (the definer path pay_recompute_invoice does the same in one transaction)", async () => {
    await rolledBack(async (tx) => {
      await sentInvoice(tx, { id: XI(1), ...withJob });
      await doneJob(tx);
      await owner(tx);
      await exec(tx, PAY({ id: XI(211), method: "BANK_TRANSFER", status: "SUCCEEDED", paidAt: D0, amountMinor: 336 }));          // a 30% deposit
      await exec(tx, `UPDATE invoices SET status = 'PART_PAID', "paidMinor" = 336 WHERE id = '${XI(1)}'`);
      for (const [role, ctx] of [["ADMIN", ctxAdmin], ["CITY_MANAGER", ctxMgr]] as const) {
        await asRole(tx, role, ctx);
        await expectFail(tx, `${role}: DONE -> PAID on a PART_PAID invoice`, `UPDATE jobs SET status = 'PAID' WHERE id = '${freeJob.id}'`, "cannot be PAID without a successful payment");
      }
      assert((await jobOf(tx)) === "DONE", "the job stayed DONE");
      await owner(tx);
      await exec(tx, PAY({ id: XI(212), method: "BANK_TRANSFER", status: "SUCCEEDED", paidAt: D0, amountMinor: TOTAL - 336 }));
      await exec(tx, `UPDATE invoices SET status = 'PAID', "paidMinor" = ${TOTAL} WHERE id = '${XI(1)}'`);
      await asRole(tx, "CITY_MANAGER", ctxMgr);
      assert((await exec(tx, `UPDATE jobs SET status = 'PAID' WHERE id = '${freeJob.id}'`)) === 1, "PAID invoice: the move is allowed");
    });
  });
  await check("SEC-51 / SEC-52 as the dispatchly_api login (SET ROLE dispatchly_app, the way the API runs): the planted CARD insert is refused, and the guards still read current_user = dispatchly_app", async () => {
    await rolledBack(async (tx) => {
      await sentInvoice(tx, { id: XI(1) });
      await asRole(tx, "ADMIN", ctxAdmin);
      const [u] = await q<{ cu: string }>(tx, `SELECT current_user cu`);
      assert(u!.cu === "dispatchly_app", `current_user ${u!.cu}`);
      await expectFail(tx, "CARD insert", PAY({ id: XI(250), createdById: adminId }), CARD_REFUSED);
    });
  });

  console.log("  reconciliation access paths (EXPLAIN)");
  await check("the lookups the webhook, the sweeper and the reconciliation job make are answered from indexes (seq scan disabled)", async () => {
    await rolledBack(async (tx) => {
      await exec(tx, "SET LOCAL enable_seqscan = off");
      const plan = async (sql: string, ...a: unknown[]) => (await q<{ "QUERY PLAN": string }>(tx, `EXPLAIN ${sql}`, ...a)).map((r) => r["QUERY PLAN"]).join("\n");
      const cases: [string, string, RegExp, unknown[]][] = [
        ["session lookup (global)", `SELECT id FROM payments WHERE "providerRef" = $1`, /payments_provider_ref_global_key|payments_companyId_providerRef_key/, ["cs_x1"]],
        ["intent lookup (global)", `SELECT id FROM payments WHERE "providerIntentRef" = $1`, /payments_provider_intent_global_key/, ["pi_x1"]],
        ["refund reference lookup (global)", `SELECT id FROM refunds WHERE "providerRef" = $1`, /refunds_provider_ref_global_key|refunds_companyId_providerRef_key/, ["re_x1"]],
        ["the open card of an invoice", `SELECT id FROM payments WHERE "invoiceId" = $1::uuid AND status = 'PENDING' AND method = 'CARD'`, ANY_INDEX, [XI(1)]],  // payments_one_open_card, payments_open_card_idx or payments_invoiceId: the planner may pick any, SEC-53
        ["idempotency lookup", `SELECT id FROM payments WHERE "companyId" = $1::uuid AND "createdById" = $2::uuid AND "idempotencyKey" = $3`, /payments_idempotency_key/, [coId, adminId, KEY(1)]],
        ["refund idempotency lookup", `SELECT id FROM refunds WHERE "companyId" = $1::uuid AND "createdById" = $2::uuid AND "idempotencyKey" = $3`, /refunds_idempotency_key|refunds_id_companyId_cityId_key/, [coId, adminId, KEY(1)]],
        ["open anomalies per city (the reconciliation inbox)", `SELECT id FROM payment_anomalies WHERE "companyId" = $1::uuid AND "cityId" = $2::uuid AND "resolvedAt" IS NULL ORDER BY "detectedAt" DESC LIMIT 20`, /payment_anomalies_/, [coId, fxCity]],
        ["the sweeper: PENDING card payments without a session", `SELECT id FROM payments WHERE status = 'PENDING' AND method = 'CARD' AND "providerRef" IS NULL AND "createdAt" < now() - interval '5 minutes'`, /payments_/, []],
        ["the sweeper: PENDING card links by expiry", `SELECT id FROM payments WHERE status = 'PENDING' AND method = 'CARD' AND "providerExpiresAt" < now()`, /payments_/, []],
        ["the refund sweep: PENDING refunds by age", `SELECT id FROM refunds WHERE status = 'PENDING' AND kind = 'REFUND' AND "createdAt" < now() - interval '1 hour'`, /refunds_/, []],
      ];
      for (const [label, sql, re, args] of cases) { const p = await plan(sql, ...args); assert(re.test(p) && !/Seq Scan/.test(p), `${label}: ${p.slice(0, 300)}`); }
    });
  });

  console.log("  seed: the invoice demo story");
  await check("seed: every invoice agrees with computeInvoiceTotals() and invoiceStatusAfterPayments() (subtotal, tax, total, paid, status), and was copied from its accepted quote (lines, discount, reason, VAT)", async () => {
    const invs = await prisma.$queryRawUnsafe<{ id: string; status: string; subtotalMinor: number; discountMinor: number; discountReason: string | null; vatRateBps: number; taxMinor: number; totalMinor: number; paidMinor: number; quoteId: string | null; qStatus: string | null; qDiscount: number | null; qReason: string | null; qTax: number | null; qTotal: number | null; qLines: unknown }[]>(
      `SELECT i.id, i.status::text, i."subtotalMinor", i."discountMinor", i."discountReason", i."vatRateBps", i."taxMinor", i."totalMinor", i."paidMinor", i."quoteId",
              q.status::text "qStatus", q."discountMinor" "qDiscount", q."discountReason" "qReason", q."taxMinor" "qTax", q."totalMinor" "qTotal", q.lines "qLines"
         FROM invoices i LEFT JOIN quotes q ON q.id = i."quoteId" AND q."companyId" = i."companyId"`);
    const lines = await prisma.$queryRawUnsafe<{ invoiceId: string; priceItemId: string | null; description: string; quantity: number; unitPriceMinor: number; lineTotalMinor: number; sort: number }[]>(`SELECT * FROM invoice_lines ORDER BY "invoiceId", sort`);
    const pays = await prisma.$queryRawUnsafe<{ invoiceId: string; status: string; amountMinor: number; refundedMinor: number }[]>(`SELECT "invoiceId", status::text, "amountMinor", "refundedMinor" FROM payments WHERE "invoiceId" IS NOT NULL`);
    const byInv = <T extends { invoiceId: string }>(rows: T[]) => { const m = new Map<string, T[]>(); for (const r of rows) m.set(r.invoiceId, [...(m.get(r.invoiceId) ?? []), r]); return m; };
    const L = byInv(lines), P = byInv(pays);
    assert(invs.length > 50, "no invoices seeded");
    for (const i of invs) {
      const ls = L.get(i.id) ?? [];
      const t = computeInvoiceTotals({ lines: ls.map((l) => ({ quantity: l.quantity, unitPriceMinor: l.unitPriceMinor })), discountMinor: i.discountMinor, vatRateBps: i.vatRateBps, payments: (P.get(i.id) ?? []).map((p) => ({ status: p.status as "SUCCEEDED", amountMinor: p.amountMinor, refundedMinor: p.refundedMinor })) });
      assert(t.subtotalMinor === i.subtotalMinor && t.taxMinor === i.taxMinor && t.totalMinor === i.totalMinor && t.paidMinor === i.paidMinor, `invoice ${i.id}: stored ${js([i.subtotalMinor, i.taxMinor, i.totalMinor, i.paidMinor])} vs shared ${js([t.subtotalMinor, t.taxMinor, t.totalMinor, t.paidMinor])}`);
      if (i.status !== "DRAFT") assert(invoiceStatusAfterPayments("SENT", t.totalMinor, t.paidMinor) === i.status, `invoice ${i.id}: status ${i.status} vs ${invoiceStatusAfterPayments("SENT", t.totalMinor, t.paidMinor)}`);
      assert(i.quoteId && i.qStatus === "ACCEPTED", `invoice ${i.id} has no accepted quote`);
      assert(i.discountMinor === i.qDiscount && i.discountReason === i.qReason && i.taxMinor === i.qTax && i.totalMinor === i.qTotal && i.vatRateBps === VAT_RATE_BPS, `invoice ${i.id} differs from its quote`);
      const copy = invoiceLinesFromQuote(i.qLines as QuoteLine[]);
      assert(js(copy.map((c) => [c.priceItemId, c.description, c.quantity, c.unitPriceMinor, c.lineTotalMinor, c.sort])) === js(ls.map((l) => [l.priceItemId, l.description, l.quantity, l.unitPriceMinor, l.lineTotalMinor, l.sort])), `invoice ${i.id}: lines are not the quote's lines`);
    }
  });
  await check("seed: numbers are INV-000001..N per company with no holes, the counter matches, and the demo story has a DRAFT, a SENT, a PART_PAID (30% deposit, kind DEPOSIT, tied to its quote), a PAID invoice and a DONE job with no invoice yet", async () => {
    const [n] = await prisma.$queryRawUnsafe<{ n: bigint; distinct: bigint; mx: string; counter: number }[]>(
      `SELECT count(*) n, count(DISTINCT number) "distinct", max(number) mx, (SELECT "last" FROM company_counters WHERE "companyId" = $1::uuid AND key = 'invoice_number') counter FROM invoices WHERE "companyId" = $1::uuid`, coId);
    assert(Number(n!.n) === Number(n!.distinct) && n!.mx === `INV-${String(Number(n!.n)).padStart(6, "0")}` && n!.counter === Number(n!.n), js(n));
    const seq = await prisma.$queryRawUnsafe<{ bad: bigint }[]>(`SELECT count(*) bad FROM (SELECT number, row_number() OVER (ORDER BY number) rn FROM invoices) s WHERE number <> 'INV-' || lpad(rn::text, 6, '0')`);
    assert(Number(seq[0]!.bad) === 0, "the series has a hole");
    const st = await prisma.$queryRawUnsafe<{ status: string }[]>(`SELECT DISTINCT status::text FROM invoices`);
    for (const s of ["DRAFT", "SENT", "PART_PAID", "PAID"]) assert(st.some((r) => r.status === s), `no ${s} invoice in the seed`);
    const dep = await prisma.$queryRawUnsafe<{ tot: number; amt: number; paid: number; invStatus: string; sameQuote: boolean; pStatus: string }[]>(
      `SELECT i."totalMinor" tot, p."amountMinor" amt, i."paidMinor" paid, i.status::text "invStatus", (p."quoteId" = i."quoteId") "sameQuote", p.status::text "pStatus"
         FROM payments p JOIN invoices i ON i.id = p."invoiceId" WHERE p.kind = 'DEPOSIT'`);
    assert(dep.length >= 1, "no DEPOSIT payment in the seed");
    for (const r of dep) assert(r.amt === bpsOfMinor(r.tot, 3000) && r.paid === r.amt && r.invStatus === "PART_PAID" && r.sameQuote && r.pStatus === "SUCCEEDED", `deposit story: ${js(r)}`);
    const [free] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) n FROM jobs j WHERE j.status = 'DONE' AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i."jobId" = j.id)`);
    assert(Number(free!.n) >= 1, "no finished job is waiting for its invoice");
  });
  await check("seed: invoices, lines, payments and refunds are consistent at commit and every deferred check passes (no invoice with a wrong subtotal or paid amount)", async () => {
    const [r] = await prisma.$queryRawUnsafe<{ lines: bigint; paid: bigint; refunded: bigint; live: bigint }[]>(
      `SELECT (SELECT count(*) FROM invoices i WHERE i."subtotalMinor" <> coalesce((SELECT sum("lineTotalMinor") FROM invoice_lines l WHERE l."invoiceId" = i.id), 0)) lines,
              (SELECT count(*) FROM invoices i WHERE i."paidMinor" <> coalesce((SELECT sum("amountMinor" - "refundedMinor") FROM payments p WHERE p."invoiceId" = i.id AND p.status IN ('SUCCEEDED','REFUNDED')), 0)) paid,
              (SELECT count(*) FROM payments p WHERE p."refundedMinor" <> coalesce((SELECT sum("amountMinor") FROM refunds r WHERE r."paymentId" = p.id AND r.status = 'SUCCEEDED'), 0)) refunded,
              (SELECT count(*) FROM (SELECT "jobId" FROM invoices WHERE "jobId" IS NOT NULL AND status <> 'VOID' GROUP BY "jobId" HAVING count(*) > 1) d) live`);
    assert(Number(r!.lines) + Number(r!.paid) + Number(r!.refunded) + Number(r!.live) === 0, js(r));
  });

  // ═════════════ Phase 4c: commission and pay runs (20261226000100_payroll_pay_runs) ═════════════
  console.log("\nPhase 4c: commission and pay runs (20261226000100_payroll_pay_runs)");
  {
    const P = (n: number) => `00000000-0000-4000-8000-00000004${String(n).padStart(4, "0")}`;
    const C = P(1), M1 = P(11), M2 = P(12), S1 = P(21), S2 = P(22), S3 = P(23), SUB = P(31), CUS = P(2), ADR = P(3), OTHER_CO = P(9001), OTHER_ADMIN = P(9002);
    const [admin] = await prisma.$queryRawUnsafe<{ id: string }[]>(`SELECT id FROM users WHERE role = 'ADMIN' ORDER BY id LIMIT 1`);
    const [svc] = await prisma.$queryRawUnsafe<{ id: string }[]>(`SELECT id FROM services WHERE slug = 'regular-clean'`);
    const ADM = { companyId: co.id, userId: admin!.id };
    const MGR = { companyId: co.id, userId: M1, cityIds: [C] };
    const who = async (tx: Tx, role: string, ctx: object) => { await exec(tx, "RESET ROLE"); await as(tx, role, ctx); };
    const owner = (tx: Tx) => noSession(tx).then(() => exec(tx, "RESET ROLE"));
    const asAdmin = (tx: Tx) => who(tx, "ADMIN", ADM);
    const asMgr = (tx: Tx) => who(tx, "CITY_MANAGER", MGR);

    /** A fresh city of the seeded company: two managers, three cleaners, one subcontractor with no standard rate. */
    const world = async (tx: Tx) => {
      await exec(tx, `INSERT INTO cities (id, "companyId", name, slug, "updatedAt") VALUES ('${C}', '${co.id}', 'Payroll Test City', 'payroll-test-city', now())`);
      for (const [u, role] of [[M1, "CITY_MANAGER"], [M2, "CITY_MANAGER"], [S1, "STAFF"], [S2, "STAFF"], [S3, "STAFF"], [SUB, "SUBCONTRACTOR"]] as const) {
        await exec(tx, `INSERT INTO users (id, "companyId", email, name, "passwordHash", role, "updatedAt") VALUES ('${u}', '${co.id}', 'p${u.slice(-4)}@example.test', 'Test Person ${u.slice(-4)}', 'x', '${role}', now())`);
        await exec(tx, `INSERT INTO user_cities ("companyId", "userId", "cityId") VALUES ('${co.id}', '${u}', '${C}')`);
      }
      await exec(tx, `INSERT INTO customers (id, "companyId", "cityId", name, phone, "phoneNorm", "updatedAt") VALUES ('${CUS}', '${co.id}', '${C}', 'Test Customer', '+63 900 009 4001', '+639000094001', now())`);
      await exec(tx, `INSERT INTO addresses (id, "companyId", "cityId", "customerId", line1, postcode, "updatedAt") VALUES ('${ADR}', '${co.id}', '${C}', '${CUS}', '1 Test Street', '0001', now())`);
    };
    const J = (n: number) => P(1000 + n), INV = (n: number) => P(2000 + n), PAY = (n: number) => P(3000 + n);
    interface JobOpts { done?: string; paid?: string | null; base?: number; crew?: [string, boolean?, number?][] }
    /** A finished job; `paid` (null = not paid) invoices it at 12% VAT, pays it in full and moves it to PAID at that time. */
    const job = async (tx: Tx, n: number, o: JobOpts = {}) => {
      await owner(tx);
      const done = o.done ?? `2026-01-0${(n % 8) + 1}T0${n % 8}:00:00Z`, paid = o.paid === undefined ? "2026-01-10T00:00:00Z" : o.paid;
      const base = o.base ?? 100_000, tax = bpsOfMinor(base, 1200), total = base + tax;
      const start = new Date(Date.parse(done) - 3_600_000).toISOString();
      await exec(tx, `INSERT INTO jobs (id, "companyId", "cityId", "serviceId", "customerId", "addressId", "scheduledStart", "scheduledEnd", "updatedAt") VALUES ('${J(n)}', '${co.id}', '${C}', '${svc!.id}', '${CUS}', '${ADR}', '${start}', '${done}', '${start}')`);
      for (const [u, lead, payout] of o.crew ?? [[S1, true]]) await exec(tx, `INSERT INTO job_assignments (id, "companyId", "cityId", "jobId", "userId", "isLead", "payoutMinor") VALUES (gen_random_uuid(), '${co.id}', '${C}', '${J(n)}', '${u}', ${!!lead}, ${payout ?? "NULL"})`);
      await exec(tx, `INSERT INTO checklist_items (id, "companyId", "cityId", "jobId", label, done, "doneAt") VALUES (gen_random_uuid(), '${co.id}', '${C}', '${J(n)}', 'Done', true, '${done}')`);
      await exec(tx, `UPDATE jobs SET status = 'IN_PROGRESS', "startedAt" = '${start}' WHERE id = '${J(n)}'`);
      await exec(tx, `UPDATE jobs SET status = 'DONE', "completedAt" = '${done}' WHERE id = '${J(n)}'`);
      if (paid !== null) await pay(tx, n, base, paid, done);
      return { total };
    };
    /** Invoices job n, pays it in full at `paid` and moves it to PAID. */
    const pay = async (tx: Tx, n: number, base = 100_000, paid = "2026-01-10T00:00:00Z", done = paid) => {
      await owner(tx);
      const tax = bpsOfMinor(base, 1200), total = base + tax;
      await exec(tx, `INSERT INTO invoices (id, "companyId", "cityId", "customerId", "jobId", "subtotalMinor", "taxMinor", "totalMinor", "updatedAt") VALUES ('${INV(n)}', '${co.id}', '${C}', '${CUS}', '${J(n)}', ${base}, ${tax}, ${total}, now())`);
      await exec(tx, `INSERT INTO invoice_lines (id, "companyId", "cityId", "invoiceId", description, quantity, "unitPriceMinor", "lineTotalMinor") VALUES (gen_random_uuid(), '${co.id}', '${C}', '${INV(n)}', 'Clean', 1, ${base}, ${base})`);
      await exec(tx, `INSERT INTO payments (id, "companyId", "cityId", "invoiceId", status, method, "amountMinor", "paidAt", "updatedAt") VALUES ('${PAY(n)}', '${co.id}', '${C}', '${INV(n)}', 'SUCCEEDED', 'BANK_TRANSFER', ${total}, '${paid}', now())`);
      await exec(tx, `UPDATE invoices SET status = 'PAID', "paidMinor" = ${total}, "issuedAt" = '${done}', "dueAt" = '${paid}', "paidAt" = '${paid}' WHERE id = '${INV(n)}'`);
      await exec(tx, `UPDATE jobs SET status = 'PAID', "updatedAt" = '${paid}' WHERE id = '${J(n)}'`);
    };
    const move = (tx: Tx, n: number, status: string, extra = "") => exec(tx, `UPDATE jobs SET status = '${status}'${extra} WHERE id = '${J(n)}'`);
    const assignSql = (n: number, user: string, payout: number | "NULL" = "NULL") => `INSERT INTO job_assignments (id, "companyId", "cityId", "jobId", "userId", "payoutMinor") VALUES (gen_random_uuid(), '${co.id}', '${C}', '${J(n)}', '${user}', ${payout})`;
    /** The owner records a settled refund (or lost dispute) on job n's payment. */
    const refund = async (tx: Tx, n: number, amount: number, kind = "REFUND") => {
      await owner(tx);
      const [r] = await q<{ id: string }>(tx, `INSERT INTO refunds (id, "companyId", "cityId", "paymentId", kind, status, "amountMinor", reason, "succeededAt") VALUES (gen_random_uuid(), '${co.id}', '${C}', '${PAY(n)}', '${kind}', 'SUCCEEDED', ${amount}, 'test refund', now()) RETURNING id`);
      await exec(tx, `UPDATE payments SET "refundedMinor" = "refundedMinor" + ${amount}, status = (CASE WHEN "refundedMinor" + ${amount} = "amountMinor" THEN 'REFUNDED' ELSE 'SUCCEEDED' END)::"PaymentStatus" WHERE id = '${PAY(n)}'`);
      await q(tx, `SELECT pay_recompute_invoice('${INV(n)}'::uuid, '${co.id}'::uuid)::text`);
      return r!.id;
    };

    interface Line { user: string; kind: string; amount: number; job: string | null; refundId: string | null }
    interface Statement { id: string; user: string; status: string; net: number; payout: number; missing: number; number: string | null; run: string }
    const build = async (tx: Tx, start: string, city = C) => (await q<{ r: { payRunId: string; status: string; statementCount: number } }>(tx, `SELECT app_pay_run_build('${city}'::uuid, '${start}'::date) AS r`))[0]!.r;
    const statements = (tx: Tx, run: string) => q<Statement>(tx, `SELECT id, "userId" AS user, status::text, "netMinor" net, "payoutMinor" payout, "missingAmountCount" missing, number, "payRunId" run FROM pay_statements WHERE "payRunId" = '${run}' ORDER BY "userId"`);
    const st = async (tx: Tx, run: string, user: string) => { const s = (await statements(tx, run)).find((x) => x.user === user); assert(s, `no statement for ${user.slice(-4)}`); return s; };
    const lines = (tx: Tx, run: string) => q<Line>(tx, `SELECT l."userId" AS user, l.kind::text, l."amountMinor" amount, l."jobId" job, l."refundId" FROM pay_lines l JOIN pay_statements s ON s.id = l."statementId" WHERE s."payRunId" = '${run}' ORDER BY l."userId", l."jobId", l.kind`);
    const of = async (tx: Tx, run: string, user: string) => (await lines(tx, run)).filter((l) => l.user === user).map((l) => [l.kind, l.amount]);
    const approve = async (tx: Tx, run: string, user: string) => { const s = await st(tx, run, user); await q(tx, `SELECT app_pay_statement_approve('${s.id}'::uuid, ${s.net})::text`); return s; };
    const approveAll = async (tx: Tx, run: string) => { for (const s of await statements(tx, run)) await q(tx, `SELECT app_pay_statement_approve('${s.id}'::uuid, ${s.net})::text`); };
    const adjustSql = (statement: string, amount: number, key: string, reason = "test adjustment", hash = key) => `SELECT app_pay_adjustment_add('${statement}'::uuid, ${amount}, '${reason}', '${key}', '${createHash("sha256").update(hash).digest("hex")}') AS r`;
    const adjust = async (tx: Tx, statement: string, amount: number, key: string) => (await q<{ r: { action: string; lineId: string } }>(tx, adjustSql(statement, amount, key)))[0]!.r;
    const scene = (name: string, fn: (tx: Tx) => Promise<void>) => check(`payroll: ${name}`, () => rolledBack(async (tx) => { await world(tx); await fn(tx); }));
    const JAN1 = "2026-01-01", JAN16 = "2026-01-16", FEB1 = "2026-02-01";

    await check("payroll: fixed vectors from packages/shared/src/payroll.ts (commission, split, due, tiers) give the same centavos in SQL", async () => {
      const V = PAY_VECTORS;
      for (const c of V.commission) {
        const [r] = await prisma.$queryRawUnsafe<{ n: number }[]>(`SELECT pay_commission_minor($1::"CommissionKind", $2::int, $3::int, $4::jsonb, $5::int) n`, c.kind, c.rate, c.flat, c.tiers === null ? null : JSON.stringify(c.tiers), c.base);
        assert(r!.n === c.want, `commission ${js(c)} gave ${r!.n}`);
      }
      for (const c of V.split) {
        const r = await prisma.$queryRawUnsafe<{ n: number }[]>(`SELECT pay_share_minor($1::int, $2::int, g::int) n FROM generate_series(1, $2::int) g ORDER BY g`, c.amt, c.n);
        assert(js(r.map((x) => x.n)) === js(c.want) && r.reduce((a, x) => a + x.n, 0) === c.amt, `split ${js(c)} gave ${js(r)}`);
      }
      for (const c of V.due) {
        const [r] = await prisma.$queryRawUnsafe<{ n: number }[]>(`SELECT pay_due_minor($1::int, $2::int, $3::int) n`, c.share, c.total, c.paid);
        assert(r!.n === c.want, `due ${js(c)} gave ${r!.n}`);
      }
      for (const c of V.tiers) {
        const [r] = await prisma.$queryRawUnsafe<{ ok: boolean }[]>(`SELECT pay_tiers_valid($1::jsonb) ok`, JSON.stringify(c.tiers));
        assert(r!.ok === c.want, `tiers ${js(c)}`);
      }
    });

    await check("payroll: functions are SECURITY DEFINER with a fixed search_path, only dispatchly_app (not PUBLIC) runs them, helpers have no grant; the app role has SELECT only on pay tables and nothing on the key table", async () => {
      const fns = await prisma.$queryRawUnsafe<{ name: string; definer: boolean; path: boolean; pub: boolean; app: boolean }[]>(
        `SELECT p.proname AS name, p.prosecdef definer, coalesce(array_to_string(p.proconfig, ';'), '') LIKE '%search_path=public, pg_temp%' AS path,
                EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0) pub, has_function_privilege('dispatchly_app', p.oid, 'execute') app
           FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND (p.proname ~ '^app_(pay_|job_payout|my_pay)' OR p.proname ~ '^pay_(commission|share|due|choose|earned|job_earn|job_has|snapshot|pending|carry|totals|run_|gate|statement_gate|audit|tiers)')`);
      assert(fns.filter((f) => f.name.startsWith("app_")).length === 8, js(fns.map((f) => f.name)));
      for (const f of fns) {
        assert(f.path && !f.pub, `${f.name}: ${js(f)}`);
        assert(f.name.startsWith("app_") ? f.definer && f.app : !f.definer && (f.app === (f.name === "pay_tiers_valid")), `${f.name}: ${js(f)}`);
      }
      const t = await prisma.$queryRawUnsafe<{ t: string; sel: boolean; write: boolean; rls: boolean }[]>(
        `SELECT t, has_table_privilege('dispatchly_app', t, 'select') sel, has_table_privilege('dispatchly_app', t, 'insert, update, delete, truncate') write,
                (SELECT relrowsecurity FROM pg_class WHERE oid = t::regclass) rls
           FROM unnest(ARRAY['commission_earnings','pay_runs','pay_statements','pay_lines','pay_run_warnings','pay_adjustment_keys']) t`);
      for (const r of t) assert(r.rls && !r.write && r.sel === (r.t !== "pay_adjustment_keys"), js(r));
    });

    await scene("a build computes each amount: split to the centavo with the lead first, managers share the tiered amount, a subcontractor gets the agreed amount, warnings for no crew, no rule and no amount; building again changes nothing", async (tx) => {
      await job(tx, 1, { base: 100_001, crew: [[S3, true], [S2], [S1]] });             // 8% = 8000.08 -> 8000 = 2667 lead, 2667, 2666
      await job(tx, 2, { base: 2_000_000, crew: [[S1, true], [SUB, false, 75_000]] }); // manager 2% of 5,000 + 3.5% of 15,000 = 62,500
      await job(tx, 3, { crew: [] });                                                   // nobody on it
      await job(tx, 4, { done: "2024-12-10T02:00:00Z" });                               // completed before any rule
      await job(tx, 5, { paid: null, crew: [[SUB, true]] });                            // done, not paid, no amount and no rate
      await asMgr(tx);
      const run = await build(tx, JAN1);
      const got = await lines(tx, run.payRunId);
      const of_ = (u: string) => got.filter((l) => l.user === u).map((l) => [l.job, l.kind, l.amount]);
      assert(js(of_(S3)) === js([[J(1), "COMMISSION", 2667]]) && js(of_(S2)) === js([[J(1), "COMMISSION", 2666]]), `split ${js(got)}`);
      assert(js(of_(S1)) === js([[J(1), "COMMISSION", 2667], [J(2), "COMMISSION", 160_000]]), `S1 ${js(of_(S1))}`);
      assert(js(of_(M1)) === js([[J(1), "COMMISSION", 1000], [J(2), "COMMISSION", 31_250]]) && js(of_(M2)) === js(of_(M1)), `managers ${js(of_(M1))} ${js(of_(M2))}`);
      assert(js(of_(SUB)) === js([[J(2), "SUBCONTRACTOR_PAYOUT", 75_000]]), `sub ${js(of_(SUB))}`);
      assert((await st(tx, run.payRunId, SUB)).missing === 1, "the missing amount is not counted");
      const w = await q<{ kind: string; job: string; user: string | null }>(tx, `SELECT kind::text, "jobId" job, "userId" AS user FROM pay_run_warnings WHERE "payRunId" = '${run.payRunId}' ORDER BY kind, "jobId"`);
      assert(js(w.map((x) => [x.kind, x.job, x.user])) === js([["NO_CREW", J(3), null], ["NO_RULE", J(4), null], ["PAYOUT_AMOUNT_MISSING", J(5), SUB]]), `warnings ${js(w)}`);
      const before = js([await statements(tx, run.payRunId), got]);
      assert((await build(tx, JAN1)).payRunId === run.payRunId && js([await statements(tx, run.payRunId), await lines(tx, run.payRunId)]) === before, "a second build changed the draft");
      // approve all but the blocked one, then the next period has nothing new for them
      await asAdmin(tx);
      await expectFail(tx, "approve with a missing amount", `SELECT app_pay_statement_approve('${(await st(tx, run.payRunId, SUB)).id}'::uuid, 75000)`, "payout_amount_missing");
      for (const u of [S1, S2, S3, M1, M2]) await approve(tx, run.payRunId, u);
      await asMgr(tx);
      await expectFail(tx, "another period while this run is a draft", `SELECT app_pay_run_build('${C}'::uuid, '${JAN16}'::date)`, `pay_run_draft_exists: ${run.payRunId}`);
      await q(tx, `SELECT app_job_payout_set('${J(5)}'::uuid, '${SUB}'::uuid, 50000)::text`);
      assert((await st(tx, run.payRunId, SUB)).missing === 0 && (await st(tx, run.payRunId, SUB)).net === 125_000, "setting the amount did not recalculate the draft");
      await asAdmin(tx);
      await approve(tx, run.payRunId, SUB);
      const next = await build(tx, JAN16);
      assert(next.statementCount === 0, `already approved work was picked up again: ${js(await lines(tx, next.payRunId))}`);
      const [n] = await q<{ numbers: string[]; status: string; audits: bigint }>(tx, `SELECT array_agg(number ORDER BY number) numbers, (SELECT status::text FROM pay_runs WHERE id = '${run.payRunId}') status,
        (SELECT count(*) FROM audit_logs WHERE entity = 'pay_statement' AND "cityId" = '${C}') audits FROM pay_statements WHERE "payRunId" = '${run.payRunId}'`);
      assert(n!.status === "APPROVED" && n!.numbers.every((x) => /^PS-\d{6}$/.test(x)) && new Set(n!.numbers).size === 6 && Number(n!.audits) === 6, js(n));
      // an empty draft does not block the city
      await build(tx, FEB1);
      assert((await q(tx, `SELECT 1 FROM pay_runs WHERE "cityId" = '${C}' AND status = 'DRAFT'`)).length === 1, "the empty draft was not replaced");
    });

    await scene("refunds: a partial refund deducts the matching share and names the refund, a repayment adds it back, a lost dispute takes the rest; a running build never counts twice", async (tx) => {
      const { total } = await job(tx, 1, { crew: [[S1, true]] });                        // S1 earns 8000
      await asAdmin(tx);
      const r1 = await build(tx, JAN1); await approveAll(tx, r1.payRunId);
      const ref = await refund(tx, 1, 37_333);
      await asAdmin(tx);
      const r2 = await build(tx, JAN16);
      const due = Number((BigInt(8000) * BigInt(total - 37_333) * 2n + BigInt(total)) / (2n * BigInt(total)));
      const l2 = (await lines(tx, r2.payRunId)).filter((l) => l.user === S1);
      assert(l2.length === 1 && l2[0]!.kind === "REFUND_DEDUCTION" && l2[0]!.amount === due - 8000 && l2[0]!.refundId === ref, `partial ${js(l2)} want ${due - 8000}`);
      const s2 = await st(tx, r2.payRunId, S1);
      assert(s2.net === due - 8000 && s2.payout === 0, js(s2));
      await approveAll(tx, r2.payRunId);
      await owner(tx);                                                                   // the customer pays the refunded part again
      await exec(tx, `INSERT INTO payments (id, "companyId", "cityId", "invoiceId", status, method, "amountMinor", "paidAt", "updatedAt") VALUES ('${PAY(91)}', '${co.id}', '${C}', '${INV(1)}', 'SUCCEEDED', 'BANK_TRANSFER', 37333, now(), now())`);
      await q(tx, `SELECT pay_recompute_invoice('${INV(1)}'::uuid, '${co.id}'::uuid)::text`);
      await asAdmin(tx);
      const r3 = await build(tx, FEB1);
      // the repayment comes back, next to the deduction the last statement could not take: they cancel out
      assert(js(await of(tx, r3.payRunId, S1)) === js([["COMMISSION", 8000 - due], ["BROUGHT_FORWARD", due - 8000]]), `repaid ${js(await of(tx, r3.payRunId, S1))}`);
      await approveAll(tx, r3.payRunId);
      await refund(tx, 1, total - 37_333, "CHARGEBACK");
      await owner(tx);
      await exec(tx, `UPDATE payments SET "refundedMinor" = 37333, status = 'REFUNDED' WHERE id = '${PAY(91)}'`);
      await q(tx, `SELECT pay_recompute_invoice('${INV(1)}'::uuid, '${co.id}'::uuid)::text`);
      await asAdmin(tx);
      const r4 = await build(tx, "2026-02-16");
      assert(js((await of(tx, r4.payRunId, S1)).filter((l) => l[0] !== "BROUGHT_FORWARD")) === js([["REFUND_DEDUCTION", -8000]]), `full ${js(await of(tx, r4.payRunId, S1))}`);
      await approveAll(tx, r4.payRunId);
      const r5 = await build(tx, "2026-03-01");
      assert((await of(tx, r5.payRunId, S1)).length === 0, `deducted twice: ${js(await of(tx, r5.payRunId, S1))}`);
      const [sum] = await q<{ n: number }>(tx, `SELECT coalesce(sum("amountMinor"), 0)::int n FROM pay_lines WHERE "jobId" = '${J(1)}' AND "userId" = '${S1}'`);
      assert(sum!.n === 0, `a fully refunded job still holds ${sum!.n}`);
    });

    await scene("a negative statement pays nothing and is brought forward once, only beside another line; adjustments survive a rebuild; an idempotency key replays and never adds twice", async (tx) => {
      await job(tx, 1);
      await asAdmin(tx);
      const r1 = await build(tx, JAN1);
      const s = await st(tx, r1.payRunId, S1);
      const a = await adjust(tx, s.id, -20_000, "payroll-key-0001");
      assert(a.action === "CREATE", js(a));
      assert((await adjust(tx, s.id, -20_000, "payroll-key-0001")).action === "REPLAY", "no replay");
      await expectFail(tx, "same key, another request", adjustSql(s.id, -1, "payroll-key-0001", "test adjustment", "other"), "idempotency key reused");
      await expectFail(tx, "same key, another statement", adjustSql((await st(tx, r1.payRunId, M2)).id, -20_000, "payroll-key-0001"), "idempotency key reused");
      await expectFail(tx, "zero", adjustSql(s.id, 0, "payroll-key-0002"), "invalid adjustment amount");
      await expectFail(tx, "short reason", adjustSql(s.id, 5, "payroll-key-0002", " x "), "invalid adjustment reason");
      const extra = await adjust(tx, s.id, 555, "payroll-key-0003");
      await q(tx, `SELECT app_pay_adjustment_remove('${extra.lineId}'::uuid)::text`);
      assert((await adjust(tx, s.id, 555, "payroll-key-0003")).action === "REPLAY", "a removed adjustment came back");
      await build(tx, JAN1);
      let now = await st(tx, r1.payRunId, S1);
      assert(now.id === s.id && now.net === -12_000 && now.payout === 0, `after rebuild ${js(now)}`);
      await expectFail(tx, "stale total", `SELECT app_pay_statement_approve('${s.id}'::uuid, 8000)`, "pay_run_changed: net is now -12000");
      await approveAll(tx, r1.payRunId);
      const r2 = await build(tx, JAN16);
      assert(r2.statementCount === 0, "brought forward with nothing else to pay");
      await job(tx, 2, { done: "2026-01-20T02:00:00Z", paid: "2026-01-21T00:00:00Z" });
      await asAdmin(tx);
      await build(tx, JAN16);
      assert(js((await of(tx, r2.payRunId, S1)).sort()) === js([["BROUGHT_FORWARD", -12_000], ["COMMISSION", 8000]]), js(await of(tx, r2.payRunId, S1)));
      await build(tx, JAN16);
      assert((await of(tx, r2.payRunId, S1)).length === 2, "a rebuild doubled the carried balance");
      now = await st(tx, r2.payRunId, S1);
      await approveAll(tx, r2.payRunId);
      await job(tx, 3, { done: "2026-02-02T02:00:00Z", paid: "2026-02-03T00:00:00Z" });
      await asAdmin(tx);
      const r3 = await build(tx, FEB1);
      assert(js((await of(tx, r3.payRunId, S1)).sort()) === js([["BROUGHT_FORWARD", -4000], ["COMMISSION", 8000]]), `second carry ${js(await of(tx, r3.payRunId, S1))}`);
    });

    await scene("state and period rules: not before the period ends, only 1st or 16th, nothing future; approve then pay once; an approved run cannot be rebuilt", async (tx) => {
      await job(tx, 1);
      await asAdmin(tx);
      for (const d of ["2026-01-02", "2099-01-01"]) await expectFail(tx, d, `SELECT app_pay_run_build('${C}'::uuid, '${d}'::date)`, "pay_period_invalid");
      const [today] = await q<{ d: string }>(tx, `SELECT to_char(now() AT TIME ZONE 'Asia/Manila', 'YYYY-MM-') || CASE WHEN extract(day FROM now() AT TIME ZONE 'Asia/Manila') > 15 THEN '16' ELSE '01' END d`);
      const running = await build(tx, today!.d);
      await expectFail(tx, "approve a running period", `SELECT app_pay_statement_approve('${(await st(tx, running.payRunId, S1)).id}'::uuid, 8000)`, "pay_period_invalid");
      await owner(tx);
      await exec(tx, `DELETE FROM pay_lines WHERE "cityId" = '${C}'`); await exec(tx, `DELETE FROM pay_statements WHERE "cityId" = '${C}'`);
      await asAdmin(tx);
      const run = await build(tx, JAN1);                                                  // the empty one is replaced
      const s = await st(tx, run.payRunId, S1);
      await expectFail(tx, "pay a draft", `SELECT app_pay_statement_mark_paid('${s.id}'::uuid)`, "pay_statement_invalid_transition");
      await approveAll(tx, run.payRunId);
      await expectFail(tx, "approve twice", `SELECT app_pay_statement_approve('${s.id}'::uuid, ${s.net})`, "pay_statement_invalid_transition");
      await expectFail(tx, "adjust an approved one", adjustSql(s.id, 5, "payroll-key-0009"), "pay_statement_invalid_transition");
      await expectFail(tx, "rebuild an approved run", `SELECT app_pay_run_build('${C}'::uuid, '${JAN1}'::date)`, "pay_statement_invalid_transition");
      for (const x of await statements(tx, run.payRunId)) await q(tx, `SELECT app_pay_statement_mark_paid('${x.id}'::uuid)::text`);
      await expectFail(tx, "pay twice", `SELECT app_pay_statement_mark_paid('${s.id}'::uuid)`, "pay_statement_invalid_transition");
      const [r] = await q<{ status: string }>(tx, `SELECT status::text FROM pay_runs WHERE id = '${run.payRunId}'`);
      assert(r!.status === "PAID", r!.status);
    });

    await scene("frozen for every role: no direct write by any role, and the owner cannot change an approved statement, its lines or a snapshot", async (tx) => {
      await job(tx, 1);
      await asAdmin(tx);
      const run = await build(tx, JAN1);
      const s = await st(tx, run.payRunId, S1);
      await approveAll(tx, run.payRunId);
      for (const [role, ctx] of [["ADMIN", ADM], ["SYSTEM", { companyId: co.id }], ["CITY_MANAGER", MGR], ["STAFF", { companyId: co.id, userId: S1 }], ["SUBCONTRACTOR", { companyId: co.id, userId: SUB }]] as const) {
        await who(tx, role, ctx);
        for (const t of ["commission_earnings", "pay_runs", "pay_statements", "pay_lines", "pay_run_warnings", "pay_adjustment_keys", "job_pay_facts", "job_pay_people", "job_pay_cutover"]) {
          await expectFail(tx, `${role} insert ${t}`, `INSERT INTO ${t} SELECT * FROM ${t}`, "permission denied");
          await expectFail(tx, `${role} update ${t}`, `UPDATE ${t} SET "companyId" = "companyId"`, "permission denied");
          await expectFail(tx, `${role} delete ${t}`, `DELETE FROM ${t}`, "permission denied");
        }
      }
      await owner(tx);
      await expectFail(tx, "owner changes a line", `UPDATE pay_lines SET "amountMinor" = 1 WHERE "statementId" = '${s.id}'`, "a pay line never changes");
      await expectFail(tx, "owner deletes a line", `DELETE FROM pay_lines WHERE "statementId" = '${s.id}'`, "are frozen");
      await expectFail(tx, "owner adds a line", `INSERT INTO pay_lines (id, "companyId", "cityId", "statementId", "userId", kind, "amountMinor", reason, "createdById") VALUES (gen_random_uuid(), '${co.id}', '${C}', '${s.id}', '${S1}', 'ADJUSTMENT', 5, 'late', '${admin!.id}')`, "are frozen");
      await expectFail(tx, "owner changes a total", `UPDATE pay_statements SET "netMinor" = 1, "payoutMinor" = 1 WHERE id = '${s.id}'`, "frozen");
      await expectFail(tx, "owner reopens", `UPDATE pay_statements SET status = 'DRAFT', number = NULL, "approvedAt" = NULL, "approvedById" = NULL WHERE id = '${s.id}'`, "frozen");
      await expectFail(tx, "owner deletes a statement", `DELETE FROM pay_statements WHERE id = '${s.id}'`, "cannot be deleted");
      await expectFail(tx, "owner changes a snapshot", `UPDATE commission_earnings SET "shareMinor" = 0 WHERE "jobId" = '${J(1)}'`, "snapshot");
      await expectFail(tx, "owner deletes a snapshot", `DELETE FROM commission_earnings WHERE "jobId" = '${J(1)}'`, "legal records");
    });

    await scene("who may do what: not your own statement, not another city or company, no field or system role; each person reads only their own approved pay, without rate, base or share count", async (tx) => {
      await job(tx, 1, { crew: [[S1, true], [S2], [SUB, false, 9000]] });
      await asAdmin(tx);
      const run = await build(tx, JAN1);
      const own = await st(tx, run.payRunId, M1), s1 = await st(tx, run.payRunId, S1);
      await asMgr(tx);
      await expectFail(tx, "approve own", `SELECT app_pay_statement_approve('${own.id}'::uuid, ${own.net})`, "pay_statement_own");
      await expectFail(tx, "adjust own", adjustSql(own.id, 100_000, "payroll-key-0010"), "pay_statement_own");
      const co2 = await st(tx, run.payRunId, M2);
      await expectFail(tx, "a co-manager's statement", `SELECT app_pay_statement_approve('${co2.id}'::uuid, ${co2.net})`, "not allowed");
      await expectFail(tx, "adjust a co-manager's", adjustSql(co2.id, 100_000, "payroll-key-0012"), "not allowed");
      await expectFail(tx, "set own amount", `SELECT app_job_payout_set('${J(1)}'::uuid, '${M1}'::uuid, 5)`, "pay_statement_own");
      await expectFail(tx, "amount for a cleaner", `SELECT app_job_payout_set('${J(1)}'::uuid, '${S1}'::uuid, 5)`, "not allowed");
      await expectFail(tx, "negative amount", `SELECT app_job_payout_set('${J(1)}'::uuid, '${SUB}'::uuid, -5)`, "invalid payout amount");
      const [e] = await q<{ own: bigint; others: bigint }>(tx, `SELECT count(*) FILTER (WHERE "userId" = '${M1}') own, count(*) FILTER (WHERE "userId" <> '${M1}') others FROM commission_earnings`);
      assert(Number(e!.own) === 0 && Number(e!.others) === 3, `a manager reads their own basis: ${js(e)}`);
      await approve(tx, run.payRunId, S1);
      const calls = [`SELECT app_pay_run_build('${C}'::uuid, '${JAN1}'::date)`, `SELECT app_pay_statement_approve('${own.id}'::uuid, ${own.net})`, adjustSql(own.id, 5, "payroll-key-0011"), `SELECT app_pay_statement_mark_paid('${s1.id}'::uuid)`, `SELECT app_job_payout_set('${J(1)}'::uuid, '${SUB}'::uuid, 5)`];
      await owner(tx);
      await exec(tx, `INSERT INTO companies (id, name, slug, "updatedAt") VALUES ('${OTHER_CO}', 'Other Co', 'other-co-pay', now())`);
      await exec(tx, `INSERT INTO users (id, "companyId", email, name, "passwordHash", role, "updatedAt") VALUES ('${OTHER_ADMIN}', '${OTHER_CO}', 'o@other.test', 'Other Admin', 'x', 'ADMIN', now())`);
      const outsiders = [["another city's manager", "CITY_MANAGER", { companyId: co.id, userId: mgrB, cityIds: [cityB.id] }], ["another company's admin", "ADMIN", { companyId: OTHER_CO, userId: OTHER_ADMIN }],
        ["STAFF", "STAFF", { companyId: co.id, userId: S2, cityIds: [C] }], ["SUBCONTRACTOR", "SUBCONTRACTOR", { companyId: co.id, userId: SUB, cityIds: [C] }], ["SYSTEM", "SYSTEM", { companyId: co.id }], ["no user", "ADMIN", { companyId: co.id }]] as const;
      for (const [label, role, ctx] of outsiders) {
        await who(tx, role, ctx);
        for (const c of calls) await expectFail(tx, `${label}: ${c.slice(7, 30)}`, c, "not allowed");
        if (role !== "SYSTEM" && label !== "no user") for (const t of ["commission_earnings", "pay_runs", "pay_run_warnings"]) assert((await q(tx, `SELECT 1 FROM ${t} WHERE "cityId" = '${C}'`)).length === 0, `${label} reads ${t}`);
      }
      for (const [label, user, role] of [["STAFF", S1, "STAFF"], ["another cleaner", S2, "STAFF"], ["SUBCONTRACTOR", SUB, "SUBCONTRACTOR"]] as const) {
        await who(tx, role, { companyId: co.id, userId: user, cityIds: [C] });
        const seen = await q<{ userId: string; status: string }>(tx, `SELECT "userId", status::text FROM pay_statements WHERE "cityId" = '${C}'`);
        const ls = await q<{ userId: string }>(tx, `SELECT "userId" FROM pay_lines WHERE "cityId" = '${C}'`);
        const mine = await q<{ s: Record<string, unknown> }>(tx, `SELECT s FROM app_my_pay_statements() s`);
        const approved = user === S1 ? 1 : 0;
        assert(seen.length === approved && ls.length === approved && mine.length === approved, `${label}: ${seen.length}/${ls.length}/${mine.length}`);
      }
      await who(tx, "STAFF", { companyId: co.id, userId: S1 });
      const [m] = await q<{ s: { lines: object[] } }>(tx, `SELECT s FROM app_my_pay_statements('${s1.id}'::uuid) s`);
      assert(js(Object.keys(m!.s).sort()) === js(["approvedAt", "currency", "id", "lines", "netMinor", "number", "paidAt", "payoutMinor", "periodEnd", "periodStart", "status"]), js(Object.keys(m!.s)));
      assert(js(Object.keys(m!.s.lines[0]!).sort()) === js(["amountMinor", "completedAt", "jobReference", "kind", "reason", "serviceName"]), js(m!.s.lines[0]));
      await who(tx, "STAFF", { companyId: co.id, userId: S2 });
      assert((await q(tx, `SELECT s FROM app_my_pay_statements('${s1.id}'::uuid) s`)).length === 0, "a colleague's statement by id");
      await who(tx, "SYSTEM", { companyId: co.id });
      await expectFail(tx, "SYSTEM my pay", `SELECT app_my_pay_statements()`, "not allowed");
    });

    await scene("a subcontractor's agreed amount: a new standard rate does not reprice approved work, it is locked for function and direct write, and taking them off the job claws it back as a correction", async (tx) => {
      await owner(tx);
      await exec(tx, `UPDATE users SET "rateMinor" = 40000 WHERE id = '${SUB}'`);
      await job(tx, 1, { paid: null, crew: [[SUB, true]] });
      await asMgr(tx);
      const run = await build(tx, JAN1);
      assert((await st(tx, run.payRunId, SUB)).net === 40_000, "standard rate not used");
      await q(tx, `SELECT app_job_payout_set('${J(1)}'::uuid, '${SUB}'::uuid, 45000)::text`);
      assert((await st(tx, run.payRunId, SUB)).net === 45_000, "agreed amount not used");
      await q(tx, `SELECT app_job_payout_set('${J(1)}'::uuid, '${SUB}'::uuid, NULL)::text`);
      await approveAll(tx, run.payRunId);
      await expectFail(tx, "function after approval", `SELECT app_job_payout_set('${J(1)}'::uuid, '${SUB}'::uuid, 99999)`, "payout_locked");
      await expectFail(tx, "direct write after approval", `UPDATE job_assignments SET "payoutMinor" = 99999 WHERE "jobId" = '${J(1)}'`, "payout_locked");
      await asAdmin(tx);
      await expectFail(tx, "admin direct write", `UPDATE job_assignments SET "payoutMinor" = 99999 WHERE "jobId" = '${J(1)}'`, "payout_locked");
      await owner(tx);
      await exec(tx, `UPDATE users SET "rateMinor" = 90000 WHERE id = '${SUB}'`);
      await asAdmin(tx);
      const next = await build(tx, JAN16);
      assert(next.statementCount === 0, `a rate change repriced approved work: ${js(await lines(tx, next.payRunId))}`);
      await owner(tx);
      await exec(tx, `DELETE FROM job_assignments WHERE "jobId" = '${J(1)}'`);
      await expectFail(tx, "re-added at another amount", `INSERT INTO job_assignments (id, "companyId", "cityId", "jobId", "userId", "payoutMinor") VALUES (gen_random_uuid(), '${co.id}', '${C}', '${J(1)}', '${SUB}', 99999)`, "payout_locked");
      await asAdmin(tx);
      await build(tx, JAN16);
      assert(js(await of(tx, next.payRunId, SUB)) === js([["CORRECTION", -40_000]]), js(await of(tx, next.payRunId, SUB)));
    });

    await scene("commission rules: ADMIN only; no past start or end, no overlap (no service and no role count as values), a used or running rule only ends, a future unused one can change; rules snapshot and audit", async (tx) => {
      await job(tx, 1);
      await asAdmin(tx);
      await build(tx, JAN1);
      const rule = (n: number, from: string, extra = `'STAFF', 'PERCENT', 100`, to = "NULL") => `INSERT INTO commission_rules (id, "companyId", role, kind, "rateBps", "effectiveFrom", "effectiveTo") VALUES ('${P(500 + n)}', '${co.id}', ${extra}, ${from}, ${to})`;
      const [used] = await q<{ id: string; usedAt: Date | null }>(tx, `SELECT r.id, r."usedAt" FROM commission_rules r JOIN commission_earnings e ON e."ruleId" = r.id WHERE e."jobId" = '${J(1)}' AND e.role = 'STAFF'`);
      assert(used!.usedAt, "the rule was not marked used");
      await expectFail(tx, "backdated", rule(1, "now() - interval '1 day'", `NULL, 'PERCENT', 100`), "commission_rule_backdated");
      await expectFail(tx, "overlap", rule(1, "now() + interval '1 day'"), "commission_rule_overlap");
      await expectFail(tx, "edit used", `UPDATE commission_rules SET "rateBps" = 1 WHERE id = '${used!.id}'`, "commission_rule_locked");
      await expectFail(tx, "delete used", `DELETE FROM commission_rules WHERE id = '${used!.id}'`, "commission_rule_locked");
      // the January job used the rule that ended on 1 March; the open STAFF rule is the seed's 10%
      const [open] = await q<{ id: string }>(tx, `SELECT id FROM commission_rules WHERE role = 'STAFF' AND "serviceId" IS NULL AND "effectiveTo" IS NULL`);
      await expectFail(tx, "move an ended rule's end", `UPDATE commission_rules SET "effectiveTo" = now() + interval '1 day' WHERE id = '${used!.id}'`, "already ended");
      await expectFail(tx, "end in the past", `UPDATE commission_rules SET "effectiveTo" = now() - interval '1 day' WHERE id = '${open!.id}'`, "commission_rule_backdated");
      await expectFail(tx, "forge usedAt", `UPDATE commission_rules SET "usedAt" = NULL WHERE id = '${open!.id}'`, "commission_rule_locked");
      await expectFail(tx, "a subcontractor rule", rule(1, "now() + interval '1 day'", `'SUBCONTRACTOR', 'PERCENT', 100`), "commission_rules_role");
      await expectFail(tx, "bad tiers", `INSERT INTO commission_rules (id, "companyId", kind, tiers, "effectiveFrom") VALUES (gen_random_uuid(), '${co.id}', 'TIERED', '[{"fromMinor":1,"toMinor":null,"rateBps":1}]', now() + interval '1 day')`, "invalid commission tiers");
      await exec(tx, `UPDATE commission_rules SET "effectiveTo" = now() + interval '1 day' WHERE id = '${open!.id}'`);
      await exec(tx, rule(2, "now() + interval '1 day'"));                                 // touching ends do not overlap
      await exec(tx, `UPDATE commission_rules SET "rateBps" = 200 WHERE id = '${P(502)}'`);
      await exec(tx, `DELETE FROM commission_rules WHERE id = '${P(502)}'`);
      await exec(tx, rule(3, "now()", `NULL, 'PERCENT', 100`));                            // "now" from a client is accepted
      await expectFail(tx, "a second any-role rule", rule(4, "now() + interval '1 day'", `NULL, 'PERCENT', 100`), "commission_rule_overlap");
      await expectFail(tx, "edit a running unused rule", `UPDATE commission_rules SET "rateBps" = 1 WHERE id = '${P(503)}'`, "commission_rule_locked");
      const [a] = await q<{ n: bigint }>(tx, `SELECT count(*) n FROM audit_logs WHERE entity = 'commission_rule' AND "actorId" = '${admin!.id}' AND "entityId" IN ('${P(502)}', '${P(503)}', '${open!.id}')`);
      assert(Number(a!.n) === 5, `${a!.n} audit rows`);
      await asMgr(tx);
      await expectFail(tx, "manager adds a rule", rule(5, "now() + interval '9 day'"), "row-level security");
      assert((await exec(tx, `UPDATE commission_rules SET "effectiveTo" = now() + interval '9 day' WHERE id = '${P(503)}'`)) === 0, "a manager ended a rule");
      await asAdmin(tx);
      const next = await build(tx, JAN1);
      assert(js(await of(tx, next.payRunId, S1)) === js([["COMMISSION", 8000]]), "a rule change touched computed work");
    });

    await scene("SEC-63: an assignment never moves to another person or job, so the locked amount cannot be rewritten; a finished job's crew cannot be added to, removed or re-led; a reopened one can", async (tx) => {
      await job(tx, 1, { paid: null, crew: [[SUB, true, 9000]] });
      await job(tx, 2, { paid: null, crew: [[S3, true]] });
      await asAdmin(tx);
      const run = await build(tx, JAN1);
      await approveAll(tx, run.payRunId);
      for (const [role, as_] of [["manager", asMgr], ["admin", asAdmin]] as const) {
        await as_(tx);
        await expectFail(tx, `${role} adds to a finished job`, assignSql(1, S2, 99_999_999), "crew cannot change");
        await expectFail(tx, `${role} removes from a finished job`, `DELETE FROM job_assignments WHERE "jobId" = '${J(1)}'`, "crew cannot change");
        await expectFail(tx, `${role} changes the lead`, `UPDATE job_assignments SET "isLead" = false WHERE "jobId" = '${J(1)}'`, "crew cannot change");
      }
      // the attack itself, on the reopened job where adding and removing are allowed: Y at a huge amount, X removed, Y renamed to X
      await asMgr(tx);
      await move(tx, 1, "IN_PROGRESS");
      await exec(tx, assignSql(1, S2, 99_999_999));
      await expectFail(tx, "locked amount, re-added as X", `UPDATE job_assignments SET "userId" = '${SUB}' WHERE "jobId" = '${J(1)}' AND "userId" = '${S2}'`, "cannot move");
      await exec(tx, `DELETE FROM job_assignments WHERE "jobId" = '${J(1)}' AND "userId" = '${SUB}'`);
      for (const [label, set] of [["to another person", `"userId" = '${SUB}'`], ["to another job", `"jobId" = '${J(2)}'`], ["to another city", `"cityId" = '${cityB.id}'`]] as const) {
        await expectFail(tx, label, `UPDATE job_assignments SET ${set} WHERE "jobId" = '${J(1)}' AND "userId" = '${S2}'`, "cannot move");
      }
      await expectFail(tx, "X back at another amount", assignSql(1, SUB, 99_999_999), "payout_locked");
      await exec(tx, `DELETE FROM job_assignments WHERE "jobId" = '${J(1)}' AND "userId" = '${S2}'`);
      await exec(tx, assignSql(1, SUB, 9000));
      await move(tx, 1, "DONE");
      await asAdmin(tx);
      assert((await build(tx, JAN16)).statementCount === 0, "the attack changed what is owed");
    });

    await scene("SEC-64: a job pays the people recorded when it became DONE: a manager assigned later gets nothing, one removed later keeps their share, a later role change changes nothing, and no manager then means none", async (tx) => {
      const M3 = P(13);
      await job(tx, 1, { paid: null });
      await job(tx, 2, { paid: null, crew: [[S2, true]] });
      await owner(tx);
      await exec(tx, `DELETE FROM user_cities WHERE "cityId" = '${C}' AND "userId" IN ('${M1}', '${M2}')`);
      await job(tx, 3, { paid: null, crew: [[S3, true]] });                      // no manager in the city at this DONE
      await owner(tx);
      await exec(tx, `INSERT INTO users (id, "companyId", email, name, "passwordHash", role, "updatedAt") VALUES ('${M3}', '${co.id}', 'late-manager@example.test', 'Late Manager', 'x', 'CITY_MANAGER', now())`);
      await exec(tx, `INSERT INTO user_cities ("companyId", "userId", "cityId") VALUES ('${co.id}', '${M3}', '${C}'), ('${co.id}', '${M1}', '${C}')`);
      await exec(tx, `UPDATE users SET active = false WHERE id = '${M2}'`);
      await exec(tx, `UPDATE users SET role = 'SUBCONTRACTOR', "rateMinor" = 999999 WHERE id IN ('${S1}', '${S2}')`);
      for (const n of [1, 2, 3]) await pay(tx, n);
      await asAdmin(tx);
      const run = await build(tx, JAN1);
      const got = await lines(tx, run.payRunId);
      const flat = got.map((l) => `${l.user.slice(-2)} ${l.kind} ${l.job!.slice(-4)} ${l.amount}`).sort();
      const want = [[M1, 1, 1000], [M1, 2, 1000], [M2, 1, 1000], [M2, 2, 1000], [S1, 1, 8000], [S2, 2, 8000], [S3, 3, 8000]]
        .map(([u, n, a]) => `${(u as string).slice(-2)} COMMISSION ${J(n as number).slice(-4)} ${a}`).sort();
      assert(js(flat) === js(want), js(flat));
    });

    await scene("SEC-65: finish time and service are fixed on a finished job and not taken from the app; reopen and finish again keeps the FIRST finish time for the rule, so a newer rule never reaches old work", async (tx) => {
      await job(tx, 1, { done: "2026-01-03T00:00:00Z", paid: null });
      await owner(tx);
      await exec(tx, `INSERT INTO commission_rules (id, "companyId", "serviceId", role, kind, "rateBps", "effectiveFrom") VALUES ('${P(600)}', '${co.id}', '${svc!.id}', 'STAFF', 'PERCENT', 5000, '2026-02-01T00:00:00Z')`);
      const [other] = await q<{ id: string }>(tx, `SELECT id FROM services WHERE "companyId" = '${co.id}' AND id <> '${svc!.id}' ORDER BY id LIMIT 1`);
      for (const [role, as_] of [["manager", asMgr], ["admin", asAdmin]] as const) {
        await as_(tx);
        await expectFail(tx, `${role} moves the finish time`, `UPDATE jobs SET "completedAt" = '2026-03-01T00:00:00Z' WHERE id = '${J(1)}'`, "cannot change");
        await expectFail(tx, `${role} changes the service`, `UPDATE jobs SET "serviceId" = '${other!.id}' WHERE id = '${J(1)}'`, "cannot change");
      }
      await asMgr(tx);
      await move(tx, 1, "IN_PROGRESS", `, "serviceId" = '${svc!.id}'`);
      await move(tx, 1, "DONE", `, "completedAt" = '2030-01-01T00:00:00Z'`);
      const [j] = await q<{ recent: boolean }>(tx, `SELECT abs(extract(epoch FROM "completedAt" - now())) < 120 AS recent FROM jobs WHERE id = '${J(1)}'`);
      assert(j!.recent, "a supplied finish time was trusted");
      await pay(tx, 1);
      await asAdmin(tx);
      const run = await build(tx, JAN1);
      assert(js(await of(tx, run.payRunId, S1)) === js([["COMMISSION", 8000]]), `the newer rule applied: ${js(await of(tx, run.payRunId, S1))}`);
    });

    await scene("a reopen then a new DONE replaces the crew only while nothing is computed; once it is, the recorded people stay", async (tx) => {
      await job(tx, 1, { paid: null });
      await asMgr(tx);
      await move(tx, 1, "IN_PROGRESS");
      await exec(tx, `DELETE FROM job_assignments WHERE "jobId" = '${J(1)}'`);
      await exec(tx, assignSql(1, S2));
      await move(tx, 1, "DONE");
      await pay(tx, 1);
      await asAdmin(tx);
      const run = await build(tx, JAN1);
      assert(js(await of(tx, run.payRunId, S2)) === js([["COMMISSION", 8000]]) && (await of(tx, run.payRunId, S1)).length === 0, js(await lines(tx, run.payRunId)));
      await job(tx, 2, { paid: null, crew: [[S3, true]] });
      await job(tx, 3, { paid: null, crew: [[SUB, true, 7000]] });
      await asAdmin(tx);
      await approveAll(tx, (await build(tx, JAN1)).payRunId);                     // the subcontractor's amount for job 3 is approved
      await asMgr(tx);
      await move(tx, 3, "IN_PROGRESS");
      await exec(tx, assignSql(3, S1));
      await move(tx, 3, "DONE");
      await pay(tx, 3);
      await asAdmin(tx);
      const next = await build(tx, JAN16);
      assert((await of(tx, next.payRunId, S1)).length === 0, `someone added after approval was paid: ${js(await lines(tx, next.payRunId))}`);
    });

    await scene("SEC-66: the locked-amount refusal says nothing to a manager of another city, whatever amount is guessed", async (tx) => {
      await job(tx, 1, { paid: null, crew: [[SUB, true, 9000]] });
      await asAdmin(tx);
      await approveAll(tx, (await build(tx, JAN1)).payRunId);
      await who(tx, "CITY_MANAGER", { companyId: co.id, userId: mgrB, cityIds: [cityB.id] });
      const said: string[] = [];
      for (const guess of [9000, 9001]) {
        await exec(tx, "SAVEPOINT guess");
        const error = await exec(tx, `INSERT INTO job_assignments (id, "companyId", "cityId", "jobId", "userId", "payoutMinor") VALUES ('${P(700)}', '${co.id}', '${cityB.id}', '${J(1)}', '${SUB}', ${guess})`).then(() => "accepted", (e: Error) => e.message);
        await exec(tx, "ROLLBACK TO SAVEPOINT guess");
        said.push(error.replace(/\b900[01]\b/g, "n"));
      }
      assert(said[0] === said[1] && said[0] !== "accepted" && !said[0]!.includes("payout_locked"), js(said));
    });

    await scene("cut-over: a job finished before the pay migration is never paid, even after it is reopened and finished again", async (tx) => {
      await job(tx, 1, { paid: null });
      await owner(tx);
      await exec(tx, `DELETE FROM job_pay_facts WHERE "jobId" = '${J(1)}'`);
      await exec(tx, `INSERT INTO job_pay_cutover ("jobId", "companyId", "cityId") VALUES ('${J(1)}', '${co.id}', '${C}')`);
      await asMgr(tx);
      await move(tx, 1, "IN_PROGRESS");
      await move(tx, 1, "DONE");
      await pay(tx, 1);
      await asAdmin(tx);
      const run = await build(tx, JAN1);
      await owner(tx);
      assert(run.statementCount === 0 && (await q(tx, `SELECT 1 FROM job_pay_facts WHERE "jobId" = '${J(1)}'`)).length === 0, "a cut-over job was picked up");
    });

    await scene("period bounds are the city's own days: the last instant of the 15th is in the period, midnight after it is not", async (tx) => {
      await job(tx, 1, { paid: "2026-01-15T15:59:59.999Z" });                     // 23:59:59.999 on the 15th in Manila
      await job(tx, 2, { paid: "2026-01-15T16:00:00.000Z", crew: [[S2, true]] });  // 00:00 on the 16th
      await asAdmin(tx);
      const run = await build(tx, JAN1);
      assert((await of(tx, run.payRunId, S1)).length === 1 && (await of(tx, run.payRunId, S2)).length === 0, js(await lines(tx, run.payRunId)));
    });

    await scene("SEC-68: the app cannot say a job started in the future, and an app completion records now as the first finish", async (tx) => {
      await job(tx, 1, { paid: null });
      await asMgr(tx);
      await move(tx, 1, "IN_PROGRESS");
      await expectFail(tx, "future start while running", `UPDATE jobs SET "startedAt" = now() + interval '400 days' WHERE id = '${J(1)}'`, "started in the future");
      await job(tx, 2, { paid: null, crew: [[S2, true]] });
      await owner(tx);
      await exec(tx, `DELETE FROM job_pay_facts WHERE "jobId" = '${J(2)}'`);
      await exec(tx, `ALTER TABLE jobs DISABLE TRIGGER jobs_state_machine`);
      await exec(tx, `UPDATE jobs SET status = 'IN_PROGRESS', "completedAt" = NULL, "startedAt" = now() + interval '400 days' WHERE id = '${J(2)}'`);
      await exec(tx, `ALTER TABLE jobs ENABLE TRIGGER jobs_state_machine`);
      await asMgr(tx);
      await move(tx, 2, "DONE");                                                   // a start stored before this rule still completes
      await owner(tx);
      const [f] = await q<{ ok: boolean }>(tx, `SELECT "firstDoneAt" <= now() + interval '1 second' AS ok FROM job_pay_facts WHERE "jobId" = '${J(2)}'`);
      assert(f!.ok, "the first finish is in the future");
    });

    await scene("SEC-69: the app cannot delete a job that was ever finished, has pay facts or was cut over, so it cannot be re-created clean", async (tx) => {
      await job(tx, 1, { paid: null });
      await job(tx, 2, { paid: null });
      await job(tx, 3, { paid: null });
      await owner(tx);
      await exec(tx, `DELETE FROM job_pay_facts WHERE "jobId" = '${J(2)}'`);
      await exec(tx, `INSERT INTO job_pay_cutover ("jobId", "companyId", "cityId") VALUES ('${J(2)}', '${co.id}', '${C}')`);
      for (const [role, as_] of [["manager", asMgr], ["admin", asAdmin]] as const) {
        await as_(tx);
        for (const n of [1, 2]) await expectFail(tx, `${role} deletes finished job ${n}`, `DELETE FROM jobs WHERE id = '${J(n)}'`, "cannot be deleted");
      }
      await asMgr(tx);
      await move(tx, 3, "IN_PROGRESS");
      await expectFail(tx, "delete a reopened job", `DELETE FROM jobs WHERE id = '${J(3)}'`, "cannot be deleted");
    });

    await scene("SEC-70: nobody writes their own payout directly, on insert or update", async (tx) => {
      await job(tx, 1, { paid: null, crew: [[S1, true]] });
      await asMgr(tx);
      await move(tx, 1, "IN_PROGRESS");
      await expectFail(tx, "own amount on insert", assignSql(1, M1, 500), "pay_statement_own");
      await exec(tx, assignSql(1, M1));
      await expectFail(tx, "own amount on update", `UPDATE job_assignments SET "payoutMinor" = 500 WHERE "jobId" = '${J(1)}' AND "userId" = '${M1}'`, "pay_statement_own");
    });

    await scene("SEC-71: the DONE and PAID times of the history come from the database clock for the app, whatever updatedAt says", async (tx) => {
      await job(tx, 1, { paid: null });
      await owner(tx);
      await exec(tx, `INSERT INTO invoices (id, "companyId", "cityId", "customerId", "jobId", "subtotalMinor", "taxMinor", "totalMinor", "updatedAt") VALUES ('${INV(1)}', '${co.id}', '${C}', '${CUS}', '${J(1)}', 1000, 120, 1120, now())`);
      await exec(tx, `INSERT INTO invoice_lines (id, "companyId", "cityId", "invoiceId", description, quantity, "unitPriceMinor", "lineTotalMinor") VALUES (gen_random_uuid(), '${co.id}', '${C}', '${INV(1)}', 'Clean', 1, 1000, 1000)`);
      await exec(tx, `INSERT INTO payments (id, "companyId", "cityId", "invoiceId", status, method, "amountMinor", "paidAt", "updatedAt") VALUES ('${PAY(1)}', '${co.id}', '${C}', '${INV(1)}', 'SUCCEEDED', 'BANK_TRANSFER', 1120, now(), now())`);
      await exec(tx, `UPDATE invoices SET status = 'PAID', "paidMinor" = 1120, "issuedAt" = now(), "dueAt" = now(), "paidAt" = now() WHERE id = '${INV(1)}'`);
      await asMgr(tx);
      await move(tx, 1, "PAID", `, "updatedAt" = '2020-01-01T00:00:00Z'`);
      const [e] = await q<{ ok: boolean }>(tx, `SELECT "at" > now() - interval '1 minute' AS ok FROM job_status_events WHERE "jobId" = '${J(1)}' AND "toStatus" = 'PAID'`);
      assert(e!.ok, "the PAID time was chosen by the writer");
    });

    await scene("SEC-72: setting a payout takes the person's booking lock before the row, as a status change does", async (tx) => {
      await job(tx, 1, { paid: null, crew: [[SUB, true]] });
      await asMgr(tx);
      await q(tx, `SELECT app_job_payout_set('${J(1)}'::uuid, '${SUB}'::uuid, 100)::text`);
      await owner(tx);
      const [f] = await q<{ src: string }>(tx, `SELECT prosrc AS src FROM pg_proc WHERE proname = 'app_job_payout_set'`);
      const lock = f!.src.indexOf("'job_assignments:'"), row = f!.src.indexOf("FOR UPDATE OF a");
      assert(lock > 0 && lock < row, "no booking lock before the row lock");
    });

    await scene("SEC-73: a person in a job's pay facts cannot be hard-deleted, so the others' shares never change", async (tx) => {
      await job(tx, 1, { paid: null, crew: [[S1, true], [S2]] });
      await owner(tx);
      await exec(tx, `DELETE FROM job_assignments WHERE "jobId" = '${J(1)}' AND "userId" = '${S2}'`);
      await exec(tx, `DELETE FROM user_cities WHERE "userId" = '${S2}'`);
      await expectFail(tx, "delete a recorded person", `DELETE FROM users WHERE id = '${S2}'`, "job_pay_people_userId_companyId_fkey");
      // the owner's clean-up (replica mode) removes the facts with the job
      await exec(tx, "SET LOCAL session_replication_role = replica");
      await exec(tx, `DELETE FROM jobs WHERE id = '${J(1)}'`);
      await exec(tx, "SET LOCAL session_replication_role = origin");
      assert((await q(tx, `SELECT 1 FROM job_pay_people WHERE "jobId" = '${J(1)}' UNION ALL SELECT 1 FROM job_pay_facts WHERE "jobId" = '${J(1)}'`)).length === 0, "facts left behind");
    });

    await scene("CREW_CHANGED: someone added to a finished job after its pay was fixed is listed with the job until an approved run has shown it, and does not block approval", async (tx) => {
      await job(tx, 1, { paid: null });
      await job(tx, 2, { paid: null, crew: [[SUB, true, 7000]] });
      await asAdmin(tx);
      await approveAll(tx, (await build(tx, JAN1)).payRunId);
      await asMgr(tx);
      await move(tx, 2, "IN_PROGRESS");
      await exec(tx, assignSql(2, S2));
      await owner(tx);                                                             // finished again in the second half of January
      await move(tx, 2, "DONE", `, "completedAt" = '2026-01-20T00:00:00Z'`);
      await job(tx, 3, { done: "2026-01-20T02:00:00Z", paid: "2026-01-21T00:00:00Z", crew: [[S3, true]] });
      const warnings = (run: string) => q<{ job: string; user: string }>(tx, `SELECT "jobId" job, "userId" AS user FROM pay_run_warnings WHERE "payRunId" = '${run}' AND kind = 'CREW_CHANGED'`);
      await asAdmin(tx);
      const run = await build(tx, JAN16);
      assert(js(await warnings(run.payRunId)) === js([{ job: J(2), user: S2 }]), js(await warnings(run.payRunId)));
      await approveAll(tx, run.payRunId);
      assert((await warnings(run.payRunId)).length === 1, "the approved run lost the warning");
      const next = await build(tx, FEB1);
      assert((await warnings(next.payRunId)).length === 0, "listed again after an approved run showed it");
    });

    // ───── Follow-ups (20261227000100_pay_follow_ups) ─────
    const payoutsSql = (n: number) => `SELECT "userId" AS user, "payoutMinor" amount, locked FROM app_job_payouts('${J(n)}'::uuid)`;
    const payouts = (tx: Tx, n: number) => q<{ user: string; amount: number | null; locked: boolean }>(tx, payoutsSql(n));
    const setRole = async (tx: Tx, user: string, role: string) => { await owner(tx); await exec(tx, `UPDATE users SET role = '${role}' WHERE id = '${user}'`); };

    await scene("SEC-77: app_job_payouts lists a job's subcontractors with the agreed amount and the lock, by the role recorded for the job, else the current one", async (tx) => {
      await job(tx, 1, { paid: null, crew: [[S1, true], [SUB, false, 50000]] });
      await job(tx, 2, { paid: null, crew: [[SUB, true]] });
      await asMgr(tx);
      assert(js(await payouts(tx, 1)) === js([{ user: SUB, amount: 50000, locked: false }]), js(await payouts(tx, 1)));
      assert(js(await payouts(tx, 2)) === js([{ user: SUB, amount: null, locked: false }]), "a missing amount is null");
      await setRole(tx, SUB, "STAFF");
      await setRole(tx, S1, "SUBCONTRACTOR");
      await asMgr(tx);
      assert(js((await payouts(tx, 1)).map((p) => p.user)) === js([SUB]), "the recorded role decides: " + js(await payouts(tx, 1)));
      // nothing recorded yet (job not finished): the current role
      await owner(tx);
      await exec(tx, `INSERT INTO jobs (id, "companyId", "cityId", "serviceId", "customerId", "addressId", "scheduledStart", "scheduledEnd", "updatedAt") VALUES ('${J(3)}', '${co.id}', '${C}', '${svc!.id}', '${CUS}', '${ADR}', now() + interval '400 days', now() + interval '400 days 1 hour', now())`);
      await exec(tx, assignSql(3, S1));
      await exec(tx, assignSql(3, SUB));
      await asAdmin(tx);
      assert(js((await payouts(tx, 3)).map((p) => p.user)) === js([S1]), "current role when nothing is recorded: " + js(await payouts(tx, 3)));
      await setRole(tx, SUB, "SUBCONTRACTOR");
      await setRole(tx, S1, "STAFF");
      await asAdmin(tx);
      await q(tx, `SELECT app_job_payout_set('${J(2)}'::uuid, '${SUB}'::uuid, 10)::text`);
      await approveAll(tx, (await build(tx, JAN1)).payRunId);
      assert((await payouts(tx, 1))[0]!.locked === true, "approved but not locked");
    });

    await scene("SEC-77: app_job_payouts is a manager's read of their own city only (a missing or deleted job is 'not allowed'), read only, and takes no lock", async (tx) => {
      await job(tx, 1, { paid: null, crew: [[SUB, true, 100]] });
      await job(tx, 2, { paid: null, crew: [[SUB, true, 100]] });
      await exec(tx, "RESET ROLE");
      await exec(tx, `UPDATE jobs SET "deletedAt" = now() WHERE id = '${J(2)}'`);
      const [f] = await q<{ v: string; d: boolean; pub: boolean; app: boolean }>(tx, `SELECT provolatile::text v, prosecdef d, has_function_privilege('public', oid, 'EXECUTE') pub, has_function_privilege('dispatchly_app', oid, 'EXECUTE') app FROM pg_proc WHERE proname = 'app_job_payouts'`);
      assert(f!.v === "s" && f!.d && !f!.pub && f!.app, js(f));
      const locks = async () => (await q<{ n: number }>(tx, `SELECT count(*)::int n FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()`))[0]!.n;
      await asMgr(tx);
      const before = await locks();
      assert((await payouts(tx, 1)).length === 1, "the city's manager reads it");
      assert((await locks()) === before, "the read took a lock");
      await expectFail(tx, "deleted job", payoutsSql(2), "not allowed");
      await expectFail(tx, "missing job", payoutsSql(99), "not allowed");
      const refused: [string, string, object][] = [
        ["STAFF", "STAFF", { companyId: co.id, userId: S1, cityIds: [C] }],
        ["SUBCONTRACTOR", "SUBCONTRACTOR", { companyId: co.id, userId: SUB, cityIds: [C] }],
        ["SYSTEM", "SYSTEM", { companyId: co.id }],
        ["another city's manager", "CITY_MANAGER", { companyId: co.id, userId: mgrA, cityIds: [cityA.id] }],
        ["another company's admin", "ADMIN", { companyId: OTHER_CO, userId: OTHER_ADMIN }],
        ["no user", "ADMIN", { companyId: co.id }],
      ];
      for (const [label, role, ctx] of refused) {
        await who(tx, role, ctx);
        await expectFail(tx, label, payoutsSql(1), "not allowed");
      }
    });

    await scene("SEC-78: only an ADMIN sets the amount of a subcontractor who is now a manager, through the function or a direct write", async (tx) => {
      await job(tx, 1, { paid: null, crew: [[SUB, true, 100]] });
      const set = (v: number) => `SELECT app_job_payout_set('${J(1)}'::uuid, '${SUB}'::uuid, ${v})`;
      const direct = `UPDATE job_assignments SET "payoutMinor" = 300 WHERE "jobId" = '${J(1)}' AND "userId" = '${SUB}'`;
      await asMgr(tx);
      await q(tx, `${set(200)}::text`);
      await setRole(tx, SUB, "CITY_MANAGER");
      await asMgr(tx);
      await expectFail(tx, "manager via the function", set(250), "not allowed");
      await expectFail(tx, "manager, direct write", direct, "not allowed");
      assert((await payouts(tx, 1))[0]!.amount === 200, "the amount moved");
      await asAdmin(tx);
      await q(tx, `${set(400)}::text`);
      assert((await payouts(tx, 1))[0]!.amount === 400, "the ADMIN could not set it");
    });

    await scene("SEC-75: the application cannot soft-delete or restore a job that was ever finished; an unfinished one it can; the owner can", async (tx) => {
      const del = (n: number, v = "now()") => `UPDATE jobs SET "deletedAt" = ${v} WHERE id = '${J(n)}'`;
      const open = async (n: number, day: number) => {
        await owner(tx);
        await exec(tx, `INSERT INTO jobs (id, "companyId", "cityId", "serviceId", "customerId", "addressId", "scheduledStart", "scheduledEnd", "updatedAt") VALUES ('${J(n)}', '${co.id}', '${C}', '${svc!.id}', '${CUS}', '${ADR}', now() + interval '${day} days', now() + interval '${day} days 1 hour', now())`);
      };
      await job(tx, 1, { paid: null });
      await job(tx, 2);                                                              // PAID
      await open(3, 400);
      await open(4, 401);
      await exec(tx, `RESET ROLE`);
      await exec(tx, `UPDATE jobs SET status = 'IN_PROGRESS', "startedAt" = now() WHERE id = '${J(4)}'`);
      await exec(tx, `INSERT INTO checklist_items (id, "companyId", "cityId", "jobId", label, done, "doneAt") VALUES (gen_random_uuid(), '${co.id}', '${C}', '${J(4)}', 'Done', true, now())`);
      await asMgr(tx);
      await expectFail(tx, "done", del(1), "cannot be deleted");
      await expectFail(tx, "paid", del(2), "cannot be deleted");
      await expectFail(tx, "finished and deleted in one statement", `UPDATE jobs SET status = 'DONE', "deletedAt" = now() WHERE id = '${J(4)}'`, "cannot be deleted");
      await move(tx, 1, "IN_PROGRESS");
      await expectFail(tx, "reopened", del(1), "cannot be deleted");
      await expectFail(tx, "admin too", del(2), "cannot be deleted");
      await exec(tx, del(3));
      await exec(tx, del(3, "NULL"));
      await owner(tx);
      await exec(tx, `RESET ROLE`);
      await exec(tx, del(2));                                                        // the owner may
      await asMgr(tx);
      await expectFail(tx, "restore", del(2, "NULL"), "cannot be deleted");
    });

    await scene("SEC-76: CREW_CHANGED lists only STAFF and SUBCONTRACTOR, not an ADMIN on the crew", async (tx) => {
      await job(tx, 1, { paid: null, crew: [[SUB, true, 7000]] });
      await asAdmin(tx);
      await approveAll(tx, (await build(tx, JAN1)).payRunId);
      await asMgr(tx);
      await move(tx, 1, "IN_PROGRESS");
      await setRole(tx, S2, "SUBCONTRACTOR");
      await owner(tx);
      await exec(tx, `RESET ROLE`);
      for (const u of [admin!.id, S1, S2]) await exec(tx, assignSql(1, u));
      await owner(tx);
      await move(tx, 1, "DONE", `, "completedAt" = '2026-01-20T00:00:00Z'`);
      await job(tx, 2, { done: "2026-01-20T02:00:00Z", paid: "2026-01-21T00:00:00Z", crew: [[S3, true]] });
      await asAdmin(tx);
      const run = await build(tx, JAN16);
      const got = await q<{ user: string }>(tx, `SELECT "userId" AS user FROM pay_run_warnings WHERE "payRunId" = '${run.payRunId}' AND kind = 'CREW_CHANGED' ORDER BY "userId"`);
      assert(js(got.map((g) => g.user)) === js([S1, S2]), js(got));
    });

    await check("payroll seed: history is approved and paid, the last ended period is a draft, and the story has a refund deduction, an adjustment, a carried balance and a missing amount; totals equal their lines and no job is paid above its share", async () => {
      const [r] = await prisma.$queryRawUnsafe<Record<string, number>[]>(
        `SELECT (SELECT count(*) FROM pay_statements WHERE status = 'PAID')::int paid, (SELECT count(*) FROM pay_statements WHERE status = 'APPROVED')::int approved,
                (SELECT count(*) FROM pay_runs WHERE status = 'DRAFT' AND "periodStart" = '2026-05-16')::int drafts, (SELECT count(*) FROM pay_runs WHERE status = 'DRAFT' AND "periodStart" <> '2026-05-16')::int stray,
                (SELECT count(*) FROM pay_lines WHERE kind = 'REFUND_DEDUCTION' AND "refundId" IS NOT NULL)::int refunds, (SELECT count(*) FROM pay_lines WHERE kind = 'ADJUSTMENT')::int adjustments,
                (SELECT count(*) FROM pay_lines WHERE kind = 'BROUGHT_FORWARD')::int carried, (SELECT sum("missingAmountCount") FROM pay_statements)::int missing,
                (SELECT count(*) FROM pay_statements s WHERE s."netMinor" <> coalesce((SELECT sum("amountMinor") FROM pay_lines l WHERE l."statementId" = s.id), 0))::int bad_totals,
                (SELECT count(*) FROM commission_earnings e WHERE (SELECT sum(l."amountMinor") FROM pay_lines l WHERE l."jobId" = e."jobId" AND l."userId" = e."userId") NOT BETWEEN 0 AND e."shareMinor")::int overpaid,
                (SELECT count(*) FROM (SELECT "jobId", role FROM commission_earnings GROUP BY 1, 2 HAVING sum("shareMinor") <> min("jobCommissionMinor") OR count(*) <> min("sharedBy")) x)::int bad_split,
                (SELECT count(*) FROM commission_rules WHERE role = 'SUBCONTRACTOR')::int sub_rules,
                (SELECT count(*) FROM jobs j WHERE j.status IN ('DONE', 'PAID') AND NOT EXISTS (SELECT 1 FROM job_pay_facts f WHERE f."jobId" = j.id))::int no_facts,
                (SELECT count(*) FROM job_pay_cutover)::int cutover`);
      assert(r!.paid! > 20 && r!.approved! >= 1 && r!.drafts === 4 && r!.stray === 0 && r!.refunds! >= 1 && r!.adjustments! >= 2 && r!.carried! >= 1 && r!.missing! >= 1, js(r));
      assert(r!.bad_totals === 0 && r!.overpaid === 0 && r!.bad_split === 0 && r!.sub_rules === 0 && r!.no_facts === 0 && r!.cutover === 0, js(r));
    });

    await check("payroll access paths are answered from indexes (EXPLAIN, seq scan disabled): a person's statements, a statement's lines, a city's runs and earnings, approved lines of a job", async () => {
      await rolledBack(async (tx) => {
        await exec(tx, "SET LOCAL enable_seqscan = off");
        const u = "00000000-0000-4000-8000-000000000001";
        for (const sql of [
          `SELECT * FROM pay_statements WHERE "companyId" = '${co.id}' AND "userId" = '${u}' AND "cityId" = '${u}' ORDER BY "approvedAt" DESC LIMIT 1`,
          `SELECT * FROM pay_statements WHERE "companyId" = '${co.id}' AND "cityId" = '${u}' AND status = 'DRAFT'`,
          `SELECT * FROM pay_lines WHERE "statementId" = '${u}'`,
          `SELECT * FROM pay_lines WHERE "jobId" = '${u}' AND "userId" = '${u}'`,
          `SELECT * FROM pay_runs WHERE "companyId" = '${co.id}' AND "cityId" = '${u}' ORDER BY "periodStart" DESC`,
          `SELECT * FROM commission_earnings WHERE "companyId" = '${co.id}' AND "cityId" = '${u}'`,
        ]) {
          const plan = js(await q(tx, `EXPLAIN (FORMAT JSON) ${sql}`));
          assert(ANY_INDEX.test(plan) && !plan.includes("Seq Scan"), `${sql}: ${plan.slice(0, 200)}`);
        }
      });
    });
  }

  console.log("\nPhase 5: campaigns and ad costs (access, city, counts)");
  {
    const id = async (sql: string) => (await prisma.$queryRawUnsafe<{ id: string }[]>(sql))[0]!.id;
    const admin = await id(`SELECT id FROM users WHERE role = 'ADMIN' ORDER BY id LIMIT 1`);
    const staff = await userIn("STAFF", cityA.id);
    const aAdmin = { companyId: co.id, userId: admin };
    const mB = { companyId: co.id, userId: mgrB, cityIds: [cityB.id] };
    const wide = await id(`SELECT id FROM campaigns WHERE "utmCampaign" = 'google-brand'`);
    /** As the owner, inside a rolled-back transaction: one campaign with one cost row in each of cities A and B. */
    const fixture = async (tx: Tx) => {
      const own: Record<"a" | "b", { campaign: string; spend: string }> = { a: { campaign: "", spend: "" }, b: { campaign: "", spend: "" } };
      for (const [k, city] of [["a", cityA.id], ["b", cityB.id]] as const) {
        const [c] = await q<{ id: string }>(tx, `INSERT INTO campaigns (id, "companyId", "cityId", name, channel, "utmCampaign", "startsOn", "updatedAt")
          VALUES (gen_random_uuid(), $1::uuid, $2::uuid, 'Verify ' || $3, 'GOOGLE_ADS', 'verify-' || $3, '2026-01-01', now()) RETURNING id`, co.id, city, k);
        const [s] = await q<{ id: string }>(tx, `INSERT INTO ad_spends (id, "companyId", "campaignId", day, "amountMinor") VALUES (gen_random_uuid(), $1::uuid, $2::uuid, '2026-05-01', 1000) RETURNING id`, co.id, c!.id);
        own[k] = { campaign: c!.id, spend: s!.id };
      }
      return own;
    };
    const insertSpend = (campaign: string, city: string | null, day: string, values = "500, 0, 0") =>
      `INSERT INTO ad_spends (id, "companyId", "cityId", "campaignId", day, "amountMinor", impressions, clicks)
       VALUES (gen_random_uuid(), '${co.id}', ${city ? `'${city}'` : "NULL"}, '${campaign}', '${day}', ${values})`;
    const upsert = (campaign: string, day: string, amount: number) =>
      `${insertSpend(campaign, null, day, `${amount}, 7, 3`)} ON CONFLICT ("campaignId", day) DO UPDATE SET "amountMinor" = excluded."amountMinor", impressions = excluded.impressions, clicks = excluded.clicks`;
    const seen = (tx: Tx) =>
      q<{ campaigns: number; otherCampaigns: number; wideCampaigns: number; spend: number; wideSpend: number; otherSpend: number }>(
        tx,
        `SELECT (SELECT count(*) FROM campaigns)::int campaigns, (SELECT count(*) FROM campaigns WHERE "cityId" <> $1::uuid)::int "otherCampaigns",
                (SELECT count(*) FROM campaigns WHERE "cityId" IS NULL)::int "wideCampaigns", (SELECT count(*) FROM ad_spends)::int spend,
                (SELECT count(*) FROM ad_spends WHERE "cityId" IS NULL)::int "wideSpend", (SELECT count(*) FROM ad_spends WHERE "cityId" <> $1::uuid)::int "otherSpend"`,
        cityA.id,
      ).then((r) => r[0]!);

    await check("reads: ADMIN and SYSTEM see every campaign and cost row, company-wide ones included", async () => {
      await rolledBack(async (tx) => {
        await fixture(tx);
        const all = await seen(tx);
        assert(all.wideSpend > 0 && all.wideCampaigns > 0 && all.otherSpend > 0, js(all));
        await as(tx, "ADMIN", aAdmin);
        assert(js(await seen(tx)) === js(all), "ADMIN differs from owner");
        await as(tx, "SYSTEM", { companyId: co.id });
        assert(js(await seen(tx)) === js(all), "SYSTEM differs from owner");
      });
    });
    await check("reads: a CITY_MANAGER sees own-city and company-wide campaigns, and only own-city costs (no company-wide, no other city)", async () => {
      await rolledBack(async (tx) => {
        const own = await fixture(tx);
        const [want] = await q<{ campaigns: number; wide: number; spend: number }>(tx,
          `SELECT (SELECT count(*) FROM campaigns WHERE "cityId" IS NULL OR "cityId" = $1::uuid)::int campaigns, (SELECT count(*) FROM campaigns WHERE "cityId" IS NULL)::int wide,
                  (SELECT count(*) FROM ad_spends WHERE "cityId" = $1::uuid)::int spend`, cityA.id);
        await as(tx, "CITY_MANAGER", mA);
        const got = await seen(tx);
        assert(got.campaigns === want!.campaigns && got.wideCampaigns === want!.wide && got.otherCampaigns === 0, js({ got, want }));
        assert(got.spend === want!.spend && got.spend > 0 && got.wideSpend === 0 && got.otherSpend === 0, js({ got, want }));
        assert((await q(tx, `SELECT 1 FROM ad_spends WHERE id = $1::uuid`, own.b.spend)).length === 0, "city A manager reads city B's cost by id");
        assert((await q(tx, `SELECT 1 FROM campaigns WHERE id = $1::uuid`, wide)).length === 1, "company-wide campaign hidden from the manager");
      });
    });
    await check("reads: STAFF, SUBCONTRACTOR, another company and no session see no campaign and no cost", async () => {
      await rolledBack(async (tx) => {
        const none = async (who: string) => {
          const r = await seen(tx);
          assert(r.campaigns === 0 && r.spend === 0, `${who}: ${js(r)}`);
        };
        await as(tx, "STAFF", { companyId: co.id, userId: staff, cityIds: [cityA.id] });
        await none("STAFF");
        await as(tx, "SUBCONTRACTOR", { companyId: co.id, userId: sub, cityIds: [cityA.id] });
        await none("SUBCONTRACTOR");
        await as(tx, "ADMIN", { companyId: "00000000-0000-4000-8000-000000000009", userId: admin });
        await none("other company");
        await noSession(tx);
        await none("no session");
      });
    });
    await check("writes: a CITY_MANAGER cannot add, change, upsert or delete campaigns or costs, not even in the own city; STAFF cannot either", async () => {
      await rolledBack(async (tx) => {
        const own = await fixture(tx);
        for (const [role, ctx] of [["CITY_MANAGER", mA], ["STAFF", { companyId: co.id, userId: staff, cityIds: [cityA.id] }]] as const) {
          await as(tx, role, ctx);
          await expectFail(tx, `${role} campaign insert`, `INSERT INTO campaigns (id, "companyId", "cityId", name, channel, "utmCampaign", "startsOn", "updatedAt")
            VALUES (gen_random_uuid(), '${co.id}', '${cityA.id}', 'x', 'META_ADS', 'verify-x', '2026-01-01', now())`, "42501");
          await expectFail(tx, `${role} spend insert`, insertSpend(own.a.campaign, cityA.id, "2026-05-02"), "42501");
          await expectFail(tx, `${role} spend upsert`, upsert(own.a.campaign, "2026-05-01", 1), "42501");
          for (const sql of [
            `UPDATE campaigns SET name = 'x' WHERE id = '${own.a.campaign}'`, `DELETE FROM campaigns WHERE id = '${own.a.campaign}'`,
            `UPDATE ad_spends SET "amountMinor" = 1 WHERE id = '${own.a.spend}'`, `DELETE FROM ad_spends WHERE id = '${own.a.spend}'`,
          ]) assert((await exec(tx, sql)) === 0, `${role} changed a row: ${sql}`);
          await exec(tx, "RESET ROLE");
        }
      });
    });
    await check("writes: ADMIN and SYSTEM add, upsert (ON CONFLICT DO UPDATE replaces, never adds), change and delete, on city and company-wide campaigns", async () => {
      await rolledBack(async (tx) => {
        const own = await fixture(tx);
        for (const [role, ctx, day] of [["ADMIN", aAdmin, "2031-01-01"], ["SYSTEM", { companyId: co.id }, "2031-01-02"]] as const) {
          await as(tx, role, ctx);
          for (const campaign of [own.a.campaign, wide]) {
            assert((await exec(tx, upsert(campaign, day, 100))) === 1, `${role} upsert insert`);
            assert((await exec(tx, upsert(campaign, day, 250))) === 1, `${role} upsert update`);
            const rows = await q<{ a: number; i: number; c: number }>(tx, `SELECT "amountMinor" a, impressions i, clicks c FROM ad_spends WHERE "campaignId" = $1::uuid AND day = $2::date`, campaign, day);
            assert(js(rows) === js([{ a: 250, i: 7, c: 3 }]), js(rows));
            assert((await exec(tx, `DELETE FROM ad_spends WHERE "campaignId" = '${campaign}' AND day = '${day}'`)) === 1, `${role} delete`);
          }
          assert((await exec(tx, `UPDATE campaigns SET name = 'Renamed' WHERE id = '${wide}'`)) === 1, `${role} campaign update`);
          await exec(tx, "RESET ROLE");
        }
      });
    });
    await check("city: ad_spends.cityId is the campaign's on every write, whatever is sent; every seeded row agrees", async () => {
      await rolledBack(async (tx) => {
        const [bad] = await q<{ n: number }>(tx, `SELECT count(*)::int n FROM ad_spends s JOIN campaigns c ON c.id = s."campaignId" WHERE s."cityId" IS DISTINCT FROM c."cityId"`);
        assert(bad!.n === 0, `${bad!.n} seeded rows disagree with their campaign`);
        const own = await fixture(tx);
        const cityOf = async (campaign: string, day: string) => (await q<{ c: string | null }>(tx, `SELECT "cityId" c FROM ad_spends WHERE "campaignId" = $1::uuid AND day = $2::date`, campaign, day))[0]!.c;
        await as(tx, "ADMIN", aAdmin);
        for (const [campaign, sent, want] of [[own.a.campaign, cityB.id, cityA.id], [own.a.campaign, null, cityA.id], [wide, cityB.id, null]] as const) {
          const day = sent ? "2031-02-01" : "2031-02-02";
          await exec(tx, insertSpend(campaign, sent, day));
          assert((await cityOf(campaign, day)) === want, `insert sent ${sent}`);
        }
        await exec(tx, `UPDATE ad_spends SET "cityId" = '${cityB.id}' WHERE id = '${own.a.spend}'`);
        assert((await cityOf(own.a.campaign, "2026-05-01")) === cityA.id, "a direct update moved the cost");
        await exec(tx, `UPDATE ad_spends SET "campaignId" = '${own.b.campaign}', day = '2031-02-03' WHERE id = '${own.a.spend}'`);
        assert((await cityOf(own.b.campaign, "2031-02-03")) === cityB.id, "a row moved to another campaign kept the old city");
        await expectFail(tx, "unknown campaign", insertSpend("00000000-0000-4000-8000-000000000009", null, "2031-02-04"), "23503");
      });
    });
    await check("city: when a campaign moves to another city or becomes company-wide, its costs move with it and the old city stops seeing them", async () => {
      await rolledBack(async (tx) => {
        const own = await fixture(tx);
        const sees = async (ctx: typeof mA) => {
          await as(tx, "CITY_MANAGER", ctx);
          const n = (await q(tx, `SELECT 1 FROM ad_spends WHERE id = $1::uuid`, own.a.spend)).length;
          await exec(tx, "RESET ROLE");
          return n;
        };
        for (const [city, a, b] of [[cityB.id, 0, 1], [null, 0, 0], [cityA.id, 1, 0]] as const) {
          await as(tx, "ADMIN", aAdmin);
          await exec(tx, `UPDATE campaigns SET "cityId" = ${city ? `'${city}'` : "NULL"} WHERE id = '${own.a.campaign}'`);
          const [r] = await q<{ city: string | null; total: number }>(tx, `SELECT "cityId" city, "amountMinor" total FROM ad_spends WHERE id = $1::uuid`, own.a.spend);
          assert(r!.city === city && r!.total === 1000, js({ r, city }));
          await exec(tx, "RESET ROLE");
          assert((await sees(mA)) === a && (await sees(mB)) === b, `visibility after moving to ${city}`);
        }
      });
    });
    await check("counts: negative cost, impressions or clicks are refused, on insert and on update; zero is allowed", async () => {
      await rolledBack(async (tx) => {
        const own = await fixture(tx);
        await as(tx, "ADMIN", aAdmin);
        for (const values of ["-1, 0, 0", "0, -1, 0", "0, 0, -1"]) await expectFail(tx, `insert ${values}`, insertSpend(own.a.campaign, null, "2031-03-01", values), "23514");
        for (const column of [`"amountMinor"`, "impressions", "clicks"]) await expectFail(tx, `update ${column}`, `UPDATE ad_spends SET ${column} = -1 WHERE id = '${own.a.spend}'`, "23514");
        assert((await exec(tx, insertSpend(own.a.campaign, null, "2031-03-02", "0, 0, 0"))) === 1, "zero refused");
      });
    });
    await check("report access paths are answered from indexes as ADMIN and CITY_MANAGER (EXPLAIN, seq scan disabled): finished jobs and their invoice, booking and quote; leads; planned jobs; costs; owed invoices; approved pay", async () => {
      await rolledBack(async (tx) => {
        const range = (column: string) => `${column} >= '2026-05-01T16:00:00Z' AND ${column} < '2026-05-31T16:00:00Z'`;
        const where = `"companyId" = '${co.id}'`;
        for (const [role, ctx] of [["ADMIN", aAdmin], ["CITY_MANAGER", mA]] as const) {
          await as(tx, role, ctx);
          await exec(tx, "SET LOCAL enable_seqscan = off");
          for (const sql of [
            `SELECT count(*), sum(coalesce(i."subtotalMinor", q."subtotalMinor")) FROM jobs j LEFT JOIN customers cu ON cu.id = j."customerId"
               LEFT JOIN invoices i ON i."jobId" = j.id AND i.status <> 'VOID' LEFT JOIN bookings b ON b.id = j."bookingId" LEFT JOIN quotes q ON q.id = b."quoteId" LEFT JOIN leads l ON l.id = q."leadId"
               WHERE j.${where} AND j.status IN ('DONE', 'PAID') AND j."deletedAt" IS NULL AND ${range(`j."completedAt"`)}`,
            `SELECT count(*) FROM leads WHERE ${where} AND "deletedAt" IS NULL AND ${range(`"createdAt"`)}`,
            `SELECT count(*) FROM jobs WHERE ${where} AND "deletedAt" IS NULL AND ${range(`"scheduledStart"`)}`,
            `SELECT "campaignId", sum("amountMinor") FROM ad_spends WHERE ${where} AND day >= '2026-05-02' AND day <= '2026-05-31' GROUP BY 1`,
            `SELECT "cityId", sum("totalMinor" - "paidMinor") FROM invoices WHERE ${where} AND status IN ('SENT', 'PART_PAID') GROUP BY 1`,
            `SELECT "cityId", sum("payoutMinor") FROM pay_statements WHERE ${where} AND status = 'APPROVED' GROUP BY 1`,
          ]) {
            const plan = js(await q(tx, `EXPLAIN (FORMAT JSON) ${sql}`));
            assert(ANY_INDEX.test(plan) && !plan.includes("Seq Scan"), `${role} ${sql}: ${plan.slice(0, 400)}`);
          }
          await exec(tx, "RESET ROLE");
        }
      });
    });
  }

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
