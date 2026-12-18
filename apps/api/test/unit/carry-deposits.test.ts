import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { type CarryTx, carryQuoteDeposits } from "../../src/invoices/carry-deposits.js";

const INVOICE = "0f000000-0000-4000-8000-0000000000aa";

function fakeTx(carried: number, paidMinor: number) {
  const queryRaw = vi.fn(async () => [{ n: carried }]);
  const findUniqueOrThrow = vi.fn(async () => ({ paidMinor }));
  return { tx: { $queryRaw: queryRaw, invoice: { findUniqueOrThrow } } as unknown as CarryTx, queryRaw, findUniqueOrThrow };
}

describe("carryQuoteDeposits (SEC-41)", () => {
  it("calls the database function once, with the invoice id as a bound uuid parameter, on the caller's transaction", async () => {
    const { tx, queryRaw } = fakeTx(1, 5_000);
    await expect(carryQuoteDeposits(tx, INVOICE, 5_000)).resolves.toEqual({ carried: 1, paidMinor: 5_000 });
    expect(queryRaw).toHaveBeenCalledTimes(1);
    const [strings, ...values] = queryRaw.mock.calls[0] as unknown as [TemplateStringsArray, ...unknown[]];
    expect(strings.join("?")).toBe("SELECT app_carry_deposits(?::uuid) AS n");
    expect(values).toEqual([INVOICE]);
  });
  it("a PENDING deposit is carried but paid stays 0: count > 0 with paidMinor 0 is fine", async () => {
    await expect(carryQuoteDeposits(fakeTx(1, 0).tx, INVOICE, 0)).resolves.toEqual({ carried: 1, paidMinor: 0 });
  });
  it.each([
    ["a deposit settled in between (paid more than priced)", 7_000],
    ["a deposit failed or was carried elsewhere in between (paid less)", 0],
  ])("%s is 409 state_conflict", async (_label, actual) => {
    await expect(carryQuoteDeposits(fakeTx(1, actual).tx, INVOICE, 5_000)).rejects.toMatchObject({ problem: expect.objectContaining({ status: 409, code: "state_conflict" }) });
  });
  it("a database refusal propagates untouched (db-errors.ts maps it; the request rolls back)", async () => {
    const err = Object.assign(new Error("not allowed"), { code: "42501" });
    const tx = { $queryRaw: vi.fn(async () => Promise.reject(err)), invoice: { findUniqueOrThrow: vi.fn() } } as unknown as CarryTx;
    await expect(carryQuoteDeposits(tx, INVOICE, 0)).rejects.toBe(err);
  });
});

/** SEC-41: there is no in-transaction switch to SYSTEM any more. SYSTEM is only opened by runAsSystem / listCompanyIds in a NEW transaction. */
describe("no in-transaction elevation to SYSTEM in apps/api/src", () => {
  const SRC = fileURLToPath(new URL("../../src", import.meta.url));
  const sources = (dir: string): Array<{ file: string; text: string }> =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = join(dir, e.name);
      if (e.isDirectory()) return sources(p);
      return /\.[cm]?[jt]sx?$/.test(e.name) ? [{ file: p.slice(SRC.length + 1), text: readFileSync(p, "utf8") }] : [];
    });
  const all = sources(SRC);

  it("nothing defines or calls asSystemInCurrentTransaction", () => {
    expect(all.length).toBeGreaterThan(10);
    expect(all.filter((s) => s.text.includes("asSystemInCurrentTransaction")).map((s) => s.file)).toEqual([]);
  });
  it("only db-context.service.ts sets app.role, and only where it opens a fresh transaction", () => {
    expect(all.filter((s) => /set_config\(\s*'app\.role'/.test(s.text)).map((s) => s.file)).toEqual(["db/db-context.service.ts"]);
    const ctx = all.find((s) => s.file === "db/db-context.service.ts")!.text;
    // run() (the request or runAsSystem context) and listCompanyIds() (boot only): two, and both inside this.prisma.$transaction(...).
    expect(ctx.match(/set_config\(\s*'app\.role'/g)).toHaveLength(2);
  });
});
