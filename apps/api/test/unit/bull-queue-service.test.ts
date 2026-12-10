import { beforeEach, describe, expect, it, vi } from "vitest";

const add = vi.fn(async () => ({ id: "x" }));
const upsertJobScheduler = vi.fn(async () => ({ id: "s" }));
const close = vi.fn(async () => undefined);
const queueCtor = vi.fn();

vi.mock("bullmq", () => ({
  Queue: class {
    constructor(...args: unknown[]) {
      queueCtor(...args);
    }
    add = add;
    upsertJobScheduler = upsertJobScheduler;
    waitUntilReady = vi.fn(async () => undefined);
    on = vi.fn();
    close = close;
  },
  Worker: class {},
}));
vi.mock("ioredis", () => ({ Redis: class { on = vi.fn(); disconnect = vi.fn(); } }));

const { BullQueueService, DEFAULT_JOB_OPTIONS } = await import("../../src/queue/bull-queue.service.js");
const config = { REDIS_URL: "redis://localhost:6379" } as never;
const co = "0e000000-0000-4000-8000-000000000001";
const lead = "0e000000-0000-4000-8000-000000000002";

describe("BullQueueService (BullMQ mocked)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("queues routing with a deterministic job id and retry defaults", async () => {
    const q = new BullQueueService(config);
    await q.enqueueRoute({ companyId: co, leadId: lead });
    expect(add).toHaveBeenCalledWith("route-lead", { companyId: co, leadId: lead }, { jobId: `route_${lead}` });
    expect(queueCtor.mock.calls[0]![1]).toMatchObject({ defaultJobOptions: DEFAULT_JOB_OPTIONS });
    expect(DEFAULT_JOB_OPTIONS).toMatchObject({ attempts: 5, backoff: { type: "exponential" } });
  });

  it("schedules the SLA check as a DELAYED job at the deadline, with ids only in the payload", async () => {
    const q = new BullQueueService(config);
    const dueAt = new Date(Date.now() + 15 * 60_000);
    await q.scheduleSlaCheck({ companyId: co, leadId: lead, dueAt });
    const [name, data, opts] = add.mock.calls[0] as unknown as [string, Record<string, unknown>, { jobId: string; delay: number }];
    expect(name).toBe("sla-check");
    expect(data).toEqual({ companyId: co, leadId: lead, dueAtMs: dueAt.getTime() });
    expect(opts.jobId).toBe(`sla_${lead}_${dueAt.getTime()}`);
    expect(opts.delay).toBeGreaterThan(14 * 60_000);
    expect(opts.delay).toBeLessThanOrEqual(15 * 60_000);
  });

  it("an SLA deadline already in the past runs now (delay 0)", async () => {
    const q = new BullQueueService(config);
    await q.scheduleSlaCheck({ companyId: co, leadId: lead, dueAt: new Date(Date.now() - 5_000) });
    expect((add.mock.calls[0] as unknown as [string, unknown, { delay: number }])[2].delay).toBe(0);
  });

  it("upserts one repeating sweep per company (idempotent scheduler id)", async () => {
    const q = new BullQueueService(config);
    await q.ensureSweeper(co);
    await q.ensureSweeper(co);
    expect(upsertJobScheduler).toHaveBeenNthCalledWith(1, `sweep_${co}`, { every: 60_000 }, { name: "sla-sweep", data: { companyId: co } });
    expect(upsertJobScheduler).toHaveBeenNthCalledWith(2, `sweep_${co}`, { every: 60_000 }, { name: "sla-sweep", data: { companyId: co } });
  });

  it("never hangs a request when Redis does not answer: the call rejects after the timeout", async () => {
    vi.useFakeTimers();
    add.mockImplementationOnce(() => new Promise(() => undefined));
    const q = new BullQueueService(config);
    const p = q.enqueueRoute({ companyId: co, leadId: lead });
    const settled = expect(p).rejects.toThrow("queue timeout");
    await vi.advanceTimersByTimeAsync(3_100);
    await settled;
    vi.useRealTimers();
  });

  it("closes the queue on shutdown and reuses one queue", async () => {
    const q = new BullQueueService(config);
    await q.enqueueRoute({ companyId: co, leadId: lead });
    await q.enqueueRoute({ companyId: co, leadId: lead });
    expect(queueCtor).toHaveBeenCalledTimes(1);
    await q.onApplicationShutdown();
    expect(close).toHaveBeenCalled();
  });
});
