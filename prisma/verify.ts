/**
 * Database checks for the migrations + seed (RLS, constraints, triggers, lookup functions, seed arithmetic).
 *
 *   DATABASE_URL=<owner url of a migrated + seeded LOCAL/dev database> pnpm --filter @dispatchly/db verify
 *
 * Every mutation runs inside a transaction that is rolled back, so the seed data is left untouched.
 * The owner connection switches to the app role with SET LOCAL ROLE (what the API does) to exercise RLS.
 * Exits non-zero when any check fails.
 */
import { PrismaClient } from "@prisma/client";
import { computeTotals, VAT_RATE_BPS } from "@dispatchly/shared";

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
    await prisma.$transaction(async (tx) => {
      await fn(tx);
      throw new Rollback();
    });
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
