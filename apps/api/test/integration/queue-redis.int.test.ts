/**
 * The real BullMQ producer and worker against a real Redis (REDIS_URL) and a real database. Fails when the queue is
 * broken. Needs Redis 7 (`pnpm services:up`; CI has a service). Set SKIP_REDIS_TESTS=true only on a machine that
 * cannot run Redis. Every run uses its own key prefix and obliterates it afterwards.
 */
import { randomBytes } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BullQueueService } from "../../src/queue/bull-queue.service.js";
import { LEAD_QUEUE, QUEUE_PORT, ROUTE_LEAD, SLA_CHECK, sweepSchedulerId } from "../../src/queue/queue.port.js";
import { LeadJobProcessor } from "../../src/routing/lead-jobs.processor.js";
import { bootApp } from "./app.js";
import { cleanup, F, ownerClient, seedFixtures } from "./support.js";

const REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(what: string, probe: () => Promise<T | null | undefined | false>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

describe.skipIf(process.env.SKIP_REDIS_TESTS === "true")("BullMQ on a real Redis", () => {
  const owner: PrismaClient = ownerClient();
  const prefix = `test-${randomBytes(6).toString("hex")}`;
  const env = { QUEUE_WORKER_ENABLED: "true", QUEUE_PREFIX: prefix, REDIS_URL };
  let connection: Redis;
  let inspect: Queue;
  let app: INestApplication;
  let close: () => Promise<void>;
  let queue: BullQueueService;

  const makeLead = (phone: string, over: Record<string, unknown> = {}) =>
    owner.lead.create({ data: { companyId: F.company, cityId: F.cityA, serviceId: F.svcRegular, name: "Queue Lead", phone, channel: "DIRECT", ...over } });
  const jobState = async (id: string) => (await inspect.getJob(id))?.getState();

  beforeAll(async () => {
    await seedFixtures(owner);
    connection = new Redis(REDIS_URL, { maxRetriesPerRequest: 1, connectTimeout: 3_000 });
    inspect = new Queue(LEAD_QUEUE, { connection, prefix });
    ({ app, close } = await bootApp((b) => b, env));
    queue = app.get(QUEUE_PORT);
    expect(await queue.ping(), `Redis is not reachable at REDIS_URL`).toBe(true);
  });

  afterAll(async () => {
    await close?.();
    await inspect?.obliterate({ force: true }).catch(() => undefined);
    await inspect?.close();
    connection?.disconnect();
    await cleanup(owner);
    await owner.$disconnect();
  });

  it("registers one sweep per company at boot, and registering again does not add another", async () => {
    const ids = async () => (await inspect.getJobSchedulers(0, -1)).map((s) => s.key);
    await until("sweepers", async () => (await ids()).includes(sweepSchedulerId(F.otherCompany)) && (await ids()).includes(sweepSchedulerId(F.company)));
    await queue.ensureSweeper(F.company);
    expect((await ids()).filter((k) => k === sweepSchedulerId(F.company))).toHaveLength(1);
  });

  it("route-lead: the worker processes it, and the same job added twice runs once", async () => {
    const lead = await makeLead("0917 970 0001");
    const data = { companyId: F.company, leadId: lead.id };
    await queue.enqueueRoute(data);
    await queue.enqueueRoute(data);
    await until("route job to complete", async () => (await jobState(`route_${lead.id}`)) === "completed");
    expect((await owner.lead.findUniqueOrThrow({ where: { id: lead.id } })).status).toBe("ASSIGNED");
    expect(await owner.leadRoutingDecision.count({ where: { leadId: lead.id } })).toBe(1);
  });

  it("sla-check: waits for the deadline, reassigns, and a re-run changes nothing", async () => {
    const dueAt = new Date(Date.now() + 2_000);
    const lead = await makeLead("0917 970 0002", { status: "ASSIGNED", assigneeId: F.staffA1, slaDueAt: dueAt });
    const data = { companyId: F.company, leadId: lead.id, dueAt };
    await queue.scheduleSlaCheck(data);
    await queue.scheduleSlaCheck(data);
    const jobId = `sla_${lead.id}_${dueAt.getTime()}`;
    expect(await jobState(jobId)).toBe("delayed");
    await until("sla job to complete", async () => (await jobState(jobId)) === "completed");
    expect(Date.now()).toBeGreaterThanOrEqual(dueAt.getTime());

    // the same deadline delivered again, as a retry or a duplicate would
    await inspect.add(SLA_CHECK, { companyId: F.company, leadId: lead.id, dueAtMs: dueAt.getTime() }, { jobId: `again_${lead.id}` });
    await until("second run", async () => (await jobState(`again_${lead.id}`)) === "completed");
    expect(await owner.leadRoutingDecision.count({ where: { leadId: lead.id, kind: "SLA_BREACH" } })).toBe(1);
    expect(await owner.message.count({ where: { leadId: lead.id, kind: "LEAD_REASSIGNED" } })).toBe(1);
  });

  it("shutdown lets an in-flight job finish, database and follow-up job included", async () => {
    await close();
    let started = false;
    ({ app, close } = await bootApp((b) => b, env));
    const processor = app.get(LeadJobProcessor);
    const real = processor.handle.bind(processor);
    processor.handle = async (name: string, data: unknown) => {
      if (name !== ROUTE_LEAD) return real(name, data); // a scheduled sweep may run meanwhile
      started = true;
      await sleep(1_000);
      return real(name, data);
    };
    const lead = await makeLead("0917 970 0003");
    await (app.get(QUEUE_PORT) as BullQueueService).enqueueRoute({ companyId: F.company, leadId: lead.id });
    await until("job to start", async () => started);
    await close();
    close = async () => undefined;
    expect(await jobState(`route_${lead.id}`)).toBe("completed");
    expect((await owner.lead.findUniqueOrThrow({ where: { id: lead.id } })).status).toBe("ASSIGNED");
  });
});
