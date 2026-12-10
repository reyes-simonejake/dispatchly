import { type CallHandler, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { lastValueFrom, of } from "rxjs";
import { describe, expect, it, vi } from "vitest";
import { AUDIT_EXEMPT, AUDITED } from "../../src/common/audited.js";
import { AuditInterceptor, isMutation } from "../../src/common/audit.interceptor.js";

function setup(opts: { method: string; principal?: boolean; meta?: unknown; exempt?: boolean; written?: number; params?: Record<string, string> }) {
  const record = vi.fn(async () => undefined);
  const audit = { countInCurrentTx: vi.fn(() => opts.written ?? 0), record } as never;
  const reflector = {
    getAllAndOverride: vi.fn((key: string) => (key === AUDITED ? opts.meta : key === AUDIT_EXEMPT ? opts.exempt : undefined)),
  } as unknown as Reflector;
  const ctx = {
    getType: () => "http",
    getHandler: () => () => undefined,
    getClass: () => class X {},
    switchToHttp: () => ({ getRequest: () => ({ method: opts.method, principal: opts.principal === false ? undefined : { userId: "u" }, params: opts.params ?? {}, route: { path: "/x" } }) }),
  } as unknown as ExecutionContext;
  const run = (result: unknown) => lastValueFrom(new AuditInterceptor(reflector, audit).intercept(ctx, { handle: () => of(result) } as CallHandler));
  return { record, run };
}

describe("isMutation", () => {
  it("treats GET, HEAD and OPTIONS as safe", () => {
    expect(["GET", "head", "OPTIONS"].map(isMutation)).toEqual([false, false, false]);
    expect(["POST", "PUT", "PATCH", "DELETE"].map(isMutation)).toEqual([true, true, true, true]);
  });
});

describe("AuditInterceptor", () => {
  it("does nothing for reads and public routes", async () => {
    const a = setup({ method: "GET" });
    await a.run({ id: "1" });
    const b = setup({ method: "POST", principal: false });
    await b.run({ id: "1" });
    expect(a.record).not.toHaveBeenCalled();
    expect(b.record).not.toHaveBeenCalled();
  });

  it("leaves a mutation alone when the service already wrote its audit row", async () => {
    const t = setup({ method: "POST", written: 1 });
    await expect(t.run({ id: "1" })).resolves.toEqual({ id: "1" });
    expect(t.record).not.toHaveBeenCalled();
  });

  it("writes a minimal row from @Audited when the handler wrote none", async () => {
    const t = setup({ method: "PATCH", meta: { entity: "lead", action: "UPDATE" } });
    await t.run({ id: "lead-1", secret: "never stored" });
    expect(t.record).toHaveBeenCalledWith({ action: "UPDATE", entity: "lead", entityId: "lead-1" });
  });

  it("falls back to the :id path parameter and honours a custom entityId", async () => {
    const a = setup({ method: "POST", meta: { entity: "lead", action: "UPDATE" }, params: { id: "from-path" } });
    await a.run(undefined);
    expect(a.record).toHaveBeenCalledWith(expect.objectContaining({ entityId: "from-path" }));
    const b = setup({ method: "POST", meta: { entity: "x", action: "CREATE", entityId: () => "custom" } });
    await b.run({});
    expect(b.record).toHaveBeenCalledWith(expect.objectContaining({ entityId: "custom" }));
  });

  it("refuses (so the transaction rolls back) a mutation with neither an audit row nor metadata", async () => {
    const t = setup({ method: "DELETE" });
    await expect(t.run({ id: "1" })).rejects.toThrow(/no audit row/);
  });

  it("lets an exempt route through", async () => {
    const t = setup({ method: "POST", exempt: true });
    await expect(t.run({})).resolves.toEqual({});
  });
});
