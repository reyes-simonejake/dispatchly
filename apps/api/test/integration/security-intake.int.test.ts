/** SEC-16 (intake limit must not depend on headers the client chooses) and SEC-25 (cross-site form posts). */
import type { INestApplication } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { QUEUE_PORT } from "../../src/queue/queue.port.js";
import { bootApp } from "./app.js";
import { FakeQueue } from "./fake-queue.js";
import { cleanup, F, ownerClient, seedFixtures } from "./support.js";

const owner: PrismaClient = ownerClient();
let app: INestApplication;
let close: () => Promise<void>;
let n = 0;

const body = () => ({ widgetKey: F.widgetKey, name: "Form Visitor", phone: `0917 600 ${String(++n).padStart(4, "0")}`, cityId: F.cityA, serviceId: F.svcRegular });
const submit = (ip: string, userAgent = "UA") =>
  request(app.getHttpServer()).post("/leads").set("X-Forwarded-For", ip).set("User-Agent", userAgent).send(body());
const boot = async (env: Record<string, string> = {}) => {
  ({ app, close } = await bootApp((b) => b.overrideProvider(QUEUE_PORT).useValue(new FakeQueue()), { TRUST_PROXY: "1", ...env }));
};

beforeAll(async () => {
  await seedFixtures(owner);
});
beforeEach(async () => {
  await owner.leadEvent.deleteMany({ where: { companyId: F.company } });
  await owner.lead.deleteMany({ where: { companyId: F.company } });
});
afterAll(async () => {
  delete process.env.INTAKE_COMPANY_MAX_PER_HOUR;
  await cleanup(owner);
  await owner.$disconnect();
});

describe("SEC-16: the hourly intake limit", () => {
  it("counts one address whatever User-Agent it sends", async () => {
    await boot();
    for (let i = 0; i < 5; i++) await submit("203.0.113.5", `UA-${i}`).expect(201);
    await submit("203.0.113.5", "UA-new").expect(429);
    await close();
  });

  it("says how long to wait when one device used its hour, and lets the browser read it", async () => {
    await boot();
    for (let i = 0; i < 5; i++) await submit("203.0.113.6").expect(201);
    const r = await submit("203.0.113.6").set("Origin", "https://app.example.test").expect(429);
    // The five leads were stored just now, so the wait is the rest of the hour, not "about a minute".
    const wait = Number(r.headers["retry-after"]);
    expect(wait).toBeGreaterThan(3_500);
    expect(wait).toBeLessThanOrEqual(3_600);
    expect(r.headers["access-control-expose-headers"]).toContain("Retry-After");
    expect(r.body).toMatchObject({ status: 429, code: "too_many_requests" });
    await close();
  });

  it("treats one IPv6 /64 as one address", async () => {
    await boot();
    for (let i = 1; i <= 5; i++) await submit(`2001:db8:1:2::${i}`).expect(201);
    await submit("2001:db8:1:2:ffff:ffff:ffff:ffff").expect(429);
    await submit("2001:db8:1:3::1").expect(201);
    await close();
  });

  it("caps the stored leads of one company per hour across addresses, with Retry-After", async () => {
    await boot({ INTAKE_COMPANY_MAX_PER_HOUR: "3" });
    for (let i = 1; i <= 3; i++) await submit(`198.51.100.${i}`).expect(201);
    const r = await submit("198.51.100.4").expect(429);
    expect(Number(r.headers["retry-after"])).toBeGreaterThan(0);
    expect(await owner.lead.count({ where: { companyId: F.company } })).toBe(3);
    await close();
    delete process.env.INTAKE_COMPANY_MAX_PER_HOUR;
  });
});

describe("SEC-25: only JSON bodies are accepted", () => {
  it.each([
    ["application/x-www-form-urlencoded", () => new URLSearchParams(body()).toString()],
    ["text/plain", () => JSON.stringify(body())],
    ["multipart/form-data; boundary=x", () => '--x\r\nContent-Disposition: form-data; name="name"\r\n\r\nx\r\n--x--\r\n'],
  ])("answers 415 to a cross-site %s post and stores nothing", async (type, payload) => {
    await boot();
    const r = await request(app.getHttpServer()).post("/leads").set("Origin", "https://elsewhere.test").set("Content-Type", type).send(payload());
    expect(r.status).toBe(415);
    expect(r.headers["content-type"]).toContain("application/problem+json");
    expect(await owner.lead.count({ where: { companyId: F.company } })).toBe(0);
    await close();
  });

  it("still accepts application/json with a charset", async () => {
    await boot();
    await request(app.getHttpServer()).post("/leads").set("Content-Type", "application/json; charset=utf-8").send(JSON.stringify(body())).expect(201);
    await close();
  });
});
