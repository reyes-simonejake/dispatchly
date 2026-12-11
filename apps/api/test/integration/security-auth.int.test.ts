/** SEC-22 (lockout abuse), SEC-23 (logout and absolute session lifetime), SEC-24 (security events are recorded). */
import type { INestApplication } from "@nestjs/common";
import { Logger } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bootApp } from "./app.js";
import { cleanup, emailOf, F, ownerClient, PASSWORD, seedFixtures } from "./support.js";

const owner: PrismaClient = ownerClient();
let app: INestApplication;
let close: () => Promise<void>;
const WRONG = `wrong-${"x".repeat(12)}`;

const login = (name: string, ip: string, password = PASSWORD) =>
  request(app.getHttpServer()).post("/auth/login").set("X-Forwarded-For", ip).send({ email: emailOf(name), password, companySlug: F.slug });
const refresh = (refreshToken: string) => request(app.getHttpServer()).post("/auth/refresh").send({ refreshToken });
const me = (accessToken: string) => request(app.getHttpServer()).get("/me").set("Authorization", `Bearer ${accessToken}`);

beforeEach(async () => {
  await seedFixtures(owner);
  ({ app, close } = await bootApp((b) => b, { TRUST_PROXY: "1" }));
});
afterEach(async () => {
  vi.restoreAllMocks();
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

describe("SEC-23: sessions end", () => {
  it("logout ends the access token at once; other logins of the user just refresh", async () => {
    const a = (await login("Mia Manager A", "203.0.113.1").expect(200)).body;
    const b = (await login("Mia Manager A", "203.0.113.2").expect(200)).body;
    await request(app.getHttpServer()).post("/auth/logout").send({ refreshToken: a.refreshToken }).expect(204);
    const dead = await me(a.accessToken).expect(401);
    expect(dead.body.code).toBe("session_stale");
    const again = (await refresh(b.refreshToken).expect(200)).body;
    await me(again.accessToken).expect(200);
    // replaying a dead token must not keep cutting the user's access tokens
    await request(app.getHttpServer()).post("/auth/logout").send({ refreshToken: a.refreshToken }).expect(204);
    await me(again.accessToken).expect(200);
  });

  it("a login lives at most 30 days however often it rotates", async () => {
    const first = (await login("Sam Staff One", "203.0.113.1").expect(200)).body;
    await owner.$executeRaw`UPDATE "refresh_tokens" SET "createdAt" = now() - interval '29 days' WHERE "userId" = ${F.staffA1}::uuid`;
    const second = (await refresh(first.refreshToken).expect(200)).body;
    const left = new Date(second.refreshExpiresAt).getTime() - Date.now();
    expect(left).toBeLessThanOrEqual(24 * 3600_000 + 60_000);
    await owner.$executeRaw`UPDATE "refresh_tokens" SET "createdAt" = "createdAt" - interval '2 days' WHERE "userId" = ${F.staffA1}::uuid`;
    const over = await refresh(second.refreshToken).expect(401);
    expect(over.body.code).toBe("refresh_invalid");
  });
});

describe("SEC-24: security events leave a trace without personal data", () => {
  const rows = (entity: string) => owner.auditLog.findMany({ where: { companyId: F.company, entity } });

  it("records failed login, lockout, refresh reuse and logout", async () => {
    const lines: string[] = [];
    for (const level of ["log", "warn", "error"] as const) vi.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => void lines.push(JSON.stringify(args)));
    const ok = (await login("Sol Staff Two", "203.0.113.1").expect(200)).body;
    for (let i = 0; i < 11; i++) await login("Sky Staff Three", "203.0.113.3", WRONG);
    await login("Nobody Here", "203.0.113.4", WRONG).expect(401);
    const next = (await refresh(ok.refreshToken).expect(200)).body;
    await refresh(ok.refreshToken).expect(401);
    const other = (await login("Sam Staff One", "203.0.113.5").expect(200)).body;
    await request(app.getHttpServer()).post("/auth/logout").send({ refreshToken: other.refreshToken }).expect(204);

    await vi.waitFor(async () => {
      expect((await rows("login_failure")).filter((r) => r.entityId === F.staffA3)).toHaveLength(10);
      expect((await rows("login_lockout")).map((r) => r.entityId)).toEqual([F.staffA3]);
    });
    expect((await rows("refresh_reuse")).map((r) => r.entityId)).toEqual([F.staffA2]);
    expect((await rows("user_session")).map((r) => r.entityId)).toEqual([F.staffA1]);

    const everything = lines.join("\n") + JSON.stringify(await owner.auditLog.findMany({ where: { companyId: F.company } }));
    for (const secret of [WRONG, PASSWORD, ok.refreshToken, next.refreshToken, other.accessToken, "@fixture.test", "203.0.113."]) {
      expect(everything).not.toContain(secret);
    }
    for (const event of ["login_failure", "login_lockout", "refresh_reuse", "logout"]) expect(everything).toContain(event);
  });
});
