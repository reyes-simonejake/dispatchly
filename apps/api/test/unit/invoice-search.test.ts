import { InvoiceListQuery } from "@dispatchly/shared";
import { describe, expect, it } from "vitest";
import { escapeLike } from "../../src/common/like.js";
import { invoiceSearchWhere } from "../../src/invoices/invoices.service.js";

describe("escapeLike", () => {
  it("makes %, _ and \\ literal for a Postgres LIKE (backslash first, so nothing is escaped twice)", () => {
    expect(escapeLike("%")).toBe("\\%");
    expect(escapeLike("_")).toBe("\\_");
    expect(escapeLike("\\")).toBe("\\\\");
    expect(escapeLike("\\%")).toBe("\\\\\\%");
    expect(escapeLike("50%_off")).toBe("50\\%\\_off");
  });
  it("leaves every other character alone (quotes, unicode, SQL-looking text travel as a bound parameter)", () => {
    for (const s of ["INV-000123", "O'Brien", '"quoted"', "Niño", "'; DROP TABLE invoices; --", "[a-z]*"]) expect(escapeLike(s)).toBe(s);
  });
});

describe("invoiceSearchWhere", () => {
  it("number, customer name or job reference, ignoring case, with the escaped text", () => {
    expect(invoiceSearchWhere("a%b")).toEqual({
      OR: [
        { number: { contains: "a\\%b", mode: "insensitive" } },
        { customer: { name: { contains: "a\\%b", mode: "insensitive" } } },
        { job: { is: { reference: { contains: "a\\%b", mode: "insensitive" } } } },
      ],
    });
  });
});

describe("InvoiceListQuery.q", () => {
  const q = (v: unknown) => InvoiceListQuery.safeParse({ q: v });
  it("trims; blank is the same as no q", () => {
    expect(q("  INV-1  ").data?.q).toBe("INV-1");
    expect(q("").data?.q).toBeUndefined();
    expect(q("    ").data?.q).toBeUndefined();
    expect(InvoiceListQuery.parse({}).q).toBeUndefined();
  });
  it("100 characters pass; 101, 10 000, NUL or an array are refused", () => {
    expect(q("x".repeat(100)).success).toBe(true);
    expect(q("x".repeat(101)).success).toBe(false);
    expect(q("x".repeat(10_000)).success).toBe(false);
    expect(q(" ".repeat(10_000)).success).toBe(false);
    expect(q("a\u0000b").success).toBe(false);
    expect(q(["a", "b"]).success).toBe(false);
  });
  it("wildcards and quotes are accepted as text", () => {
    for (const v of ["%", "_", "\\", "'", '"', "%_\\'"]) expect(q(v).data?.q).toBe(v);
  });
});
