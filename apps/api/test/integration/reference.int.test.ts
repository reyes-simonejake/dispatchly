/** GET /reference, the public widget catalogue and the CORS exposure of Retry-After. */
import type { INestApplication } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { bootApp } from "./app.js";
import { cleanup, emailOf, F, ownerClient, PASSWORD, seedFixtures } from "./support.js";

const owner: PrismaClient = ownerClient();
let app: INestApplication;
let close: () => Promise<void>;

const get = async (name: string, url: string) => {
  const r = await request(app.getHttpServer()).post("/auth/login").send({ email: emailOf(name), password: PASSWORD, companySlug: F.slug }).expect(200);
  return request(app.getHttpServer()).get(url).set("Authorization", `Bearer ${r.body.accessToken}`);
};
const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id).sort();

beforeAll(async () => {
  await seedFixtures(owner);
  ({ app, close } = await bootApp((b) => b, { CORS_ORIGINS: "https://app.example.test" }));
});
afterAll(async () => {
  await close();
  await cleanup(owner);
  await owner.$disconnect();
});

describe("GET /reference", () => {
  it("gives a manager their city and its people, without contact details", async () => {
    const r = await get("Mia Manager A", "/reference");
    expect(r.status).toBe(200);
    expect(ids(r.body.cities)).toEqual([F.cityA]);
    expect(ids(r.body.services)).toEqual([F.svcRegular, F.svcDeep].sort());
    expect(ids(r.body.people)).toEqual([F.mgrA, F.staffA1, F.staffA2, F.staffA3].sort());
    expect(JSON.stringify(r.body)).not.toMatch(/@fixture\.test|passwordHash|capacity/i);
  });

  it("gives the admin every city, and staff only themselves; subcontractors are refused", async () => {
    expect(ids((await get("Ana Admin", "/reference")).body.cities)).toEqual([F.cityA, F.cityB].sort());
    expect(ids((await get("Sam Staff One", "/reference")).body.people)).toEqual([F.staffA1]);
    expect((await get("Subi Crew", "/reference")).status).toBe(403);
    await request(app.getHttpServer()).get("/reference").expect(401);
  });
});

describe("GET /public/widgets/:widgetKey", () => {
  it("lists only that company's cities and services, with no login", async () => {
    const r = await request(app.getHttpServer()).get(`/public/widgets/${F.widgetKey}`).expect(200);
    expect(r.body.companyName).toBe("Fixture Co");
    expect(ids(r.body.cities)).toEqual([F.cityA, F.cityB].sort());
    expect(Object.keys(r.body).sort()).toEqual(["cities", "companyName", "services"]);
  });

  it("is 404 for an unknown key and 400 for a malformed one", async () => {
    await request(app.getHttpServer()).get(`/public/widgets/wk_${"z".repeat(32)}`).expect(404);
    await request(app.getHttpServer()).get("/public/widgets/nope").expect(400);
  });
});

describe("CORS", () => {
  it("lets the browser read Retry-After", async () => {
    const r = await request(app.getHttpServer()).get(`/public/widgets/${F.widgetKey}`).set("Origin", "https://app.example.test");
    expect(r.headers["access-control-expose-headers"]).toContain("Retry-After");
  });
});
