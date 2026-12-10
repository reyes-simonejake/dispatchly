import { afterEach, describe, expect, it, vi } from "vitest";
import { SWEEPER_RETRY_MS, SweeperRegistrar } from "../../src/queue/sweeper-registrar.service.js";

const registrar = (ids: () => Promise<string[]>, ensureSweeper: (id: string) => Promise<void>, enabled = true) =>
  new SweeperRegistrar({ listCompanyIds: ids } as never, { ensureSweeper } as never, { QUEUE_WORKER_ENABLED: enabled } as never);

describe("SweeperRegistrar", () => {
  afterEach(() => vi.useRealTimers());

  it("registers a sweep for every company", async () => {
    const ensure = vi.fn(async () => undefined);
    expect(await registrar(async () => ["a", "b"], ensure).registerAll()).toEqual({ registered: 2, failed: 0 });
    expect(ensure.mock.calls).toEqual([["a"], ["b"]]);
  });

  it("carries on past a failure and retries later until it succeeds", async () => {
    vi.useFakeTimers();
    let down = true;
    const ensure = vi.fn(async (id: string) => {
      if (down && id === "a") throw new Error("redis down");
    });
    const r = registrar(async () => ["a", "b"], ensure);
    expect(await r.registerAll()).toEqual({ registered: 1, failed: 1 });
    down = false;
    await vi.advanceTimersByTimeAsync(SWEEPER_RETRY_MS);
    expect(ensure).toHaveBeenCalledTimes(4);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("retries when the database cannot be reached, and stops on shutdown", async () => {
    vi.useFakeTimers();
    const ids = vi.fn(async (): Promise<string[]> => {
      throw new Error("db down");
    });
    const r = registrar(ids, async () => undefined);
    expect(await r.registerAll()).toEqual({ registered: 0, failed: 1 });
    r.onModuleDestroy();
    await vi.advanceTimersByTimeAsync(SWEEPER_RETRY_MS * 2);
    expect(ids).toHaveBeenCalledTimes(1);
  });

  it("does nothing on a process that runs no worker", () => {
    const ids = vi.fn(async () => []);
    registrar(ids, async () => undefined, false).onApplicationBootstrap();
    expect(ids).not.toHaveBeenCalled();
  });
});
