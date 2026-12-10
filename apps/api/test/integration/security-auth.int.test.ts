/** SEC-22: the lockout cannot be aimed at someone else. */
import type { INestApplication } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { bootApp } from "./app.js";
import { cleanup, emailOf, F, ownerClient, PASSWORD, seedFixtures } from "./support.js";

const owner: PrismaClient = ownerClient();
let app: INestApplication;
let close: () => Promise<void>;
const WRONG = `wrong-${"x".repeat(12)}`;

const login = (name: string, ip: string, password = PASSWORD) =>
  request(app.getHttpServer()).post("/auth/login").set("X-Forwarded-For", ip).send({ email: emailOf(name), password, companySlug: F.slug });
beforeEach(async () => {
  await seedFixtures(owner);
  ({ app, close } = await bootApp((b) => b, { TRUST_PROXY: "1" }));
});
afterEach(async () => {
  await close();
});
afterAll(async () => {
  await cleanup(owner);
  await owner.$disconnect();
});

describe("SEC-22: lockout cannot be aimed at someone", () => {
  it("blocks the guessing address, not the account's owner elsewhere", async () => {
    for (let i = 0; i < 10; i++) await login("Ana Admin", "203.0.113.1", WRONG).expect(401);
    const blocked = await login("Ana Admin", "203.0.113.1").expect(429);
    expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
    await login("Ana Admin", "203.0.113.2").expect(200);
  });

  it("still has an account-wide ceiling against many addresses", async () => {
    for (let a = 0; a < 10; a++) for (let i = 0; i < 10; i++) await login("Ana Admin", `198.51.100.${a}`, WRONG);
    await login("Ana Admin", "203.0.113.9").expect(429);
  }, 90_000);
});

