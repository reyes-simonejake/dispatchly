/**
 * Auth against a real database: login, refresh rotation, reuse detection, logout, "log out everywhere" and the
 * session cut-off. Needs DATABASE_URL at a migrated Postgres whose login can SET ROLE dispatchly_app (see rls.int.test.ts).
 */
import type { INestApplication } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuthService } from "../../src/auth/auth.service.js";
import { bootApp } from "./app.js";
import { cleanup, emailOf, F, ownerClient, PASSWORD, seedFixtures } from "./support.js";

const owner: PrismaClient = ownerClient();
let app: INestApplication;
let close: () => Promise<void>;

const login = (email: string, password = PASSWORD, extra: Record<string, unknown> = {}) =>
  request(app.getHttpServer()).post("/auth/login").send({ email, password, ...extra });

beforeAll(async () => {
  await seedFixtures(owner);
  ({ app, close } = await bootApp());
});
afterAll(async () => {
  await close();
  await cleanup(owner);
  await owner.$disconnect();
});

describe("POST /auth/login", () => {
  it("signs in and returns a token pair and the session", async () => {
    const res = await login(emailOf("Mia Manager A")).expect(200);
    expect(res.body.session).toMatchObject({ allCities: false, user: { id: F.mgrA, role: "CITY_MANAGER", companyId: F.company, cityIds: [F.cityA] } });
    expect(res.body.accessToken).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(res.body.refreshToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|argon2|totp/i);
    // The access token works.
    const me = await request(app.getHttpServer()).get("/me").set("Authorization", `Bearer ${res.body.accessToken}`).expect(200);
    expect(me.body.user.id).toBe(F.mgrA);
  });

  it("stores only a hash of the refresh token, and writes a LOGIN audit row", async () => {
    const res = await login(emailOf("Ana Admin")).expect(200);
    const rows = await owner.refreshToken.findMany({ where: { userId: F.admin } });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.some((r) => r.tokenHash === res.body.refreshToken)).toBe(false);
    expect(rows.every((r) => /^[0-9a-f]{64}$/.test(r.tokenHash))).toBe(true);
    const audit = await owner.auditLog.findFirst({ where: { companyId: F.company, action: "LOGIN", entityId: F.admin } });
    expect(audit).not.toBeNull();
  });

  it("answers every failure with the same 401 invalid_credentials", async () => {
    const attempts = [
      await login(emailOf("Mia Manager A"), "wrong-password-here"),
      await login("nobody@fixture.test"),
      await login(emailOf("Ivy Inactive")), // inactive, right password
      await login(emailOf("Mia Manager A"), PASSWORD, { companySlug: "no-such-company" }),
      await login(emailOf("Mia Manager A"), PASSWORD, { companySlug: F.otherSlug }), // right user, wrong company
    ];
    for (const r of attempts) {
      expect(r.status).toBe(401);
      expect(r.body).toMatchObject({ status: 401, code: "invalid_credentials" });
    }
    expect(new Set(attempts.map((r) => JSON.stringify({ ...r.body, instance: undefined }))).size).toBe(1);
  });

  it("refuses a user whose stored hash is not a valid argon2 string (no 500)", async () => {
    await owner.$executeRaw`UPDATE "users" SET "passwordHash" = '!seed-admin-login-disabled-on-non-local-database' WHERE "id" = ${F.sub}::uuid`;
    const r = await login(emailOf("Subi Crew"));
    expect(r.status).toBe(401);
    expect(r.body.code).toBe("invalid_credentials");
  });

  it("refuses a 2FA account whose stored secret cannot be read, instead of skipping the factor", async () => {
    await owner.$executeRaw`UPDATE "users" SET "totpSecretEnc" = 'enc:v1:xxxx' WHERE "id" = ${F.mgrB}::uuid`;
    const r = await login(emailOf("Max Manager B"));
    expect(r.status).toBe(401);
    expect(r.body.code).toBe("totp_not_supported");
    await owner.$executeRaw`UPDATE "users" SET "totpSecretEnc" = NULL WHERE "id" = ${F.mgrB}::uuid`;
  });

  it("validates the body (400) and rejects a role or company chosen by the client", async () => {
    const bad = await request(app.getHttpServer()).post("/auth/login").send({ email: "not-an-email", password: "x" }).expect(400);
    expect(bad.body.code).toBe("validation_failed");
    // role/companyId in the body are dropped, not honoured
    const res = await login(emailOf("Sam Staff One"), PASSWORD, { role: "ADMIN", companyId: F.otherCompany }).expect(200);
    expect(res.body.session.user).toMatchObject({ role: "STAFF", companyId: F.company });
  });
});

describe("POST /auth/refresh", () => {
  it("rotates: a new pair comes back and the old refresh token stops working", async () => {
    const first = (await login(emailOf("Sol Staff Two")).expect(200)).body;
    const second = (await request(app.getHttpServer()).post("/auth/refresh").send({ refreshToken: first.refreshToken }).expect(200)).body;
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(second.session.user.id).toBe(F.staffA2);
    const replay = await request(app.getHttpServer()).post("/auth/refresh").send({ refreshToken: first.refreshToken });
    expect(replay.status).toBe(401);
    expect(replay.body.code).toBe("refresh_reused");
  });

  it("reuse of a spent token kills the whole family and the access tokens issued so far", async () => {
    const first = (await login(emailOf("Sky Staff Three")).expect(200)).body;
    const second = (await request(app.getHttpServer()).post("/auth/refresh").send({ refreshToken: first.refreshToken }).expect(200)).body;
    await request(app.getHttpServer()).post("/auth/refresh").send({ refreshToken: first.refreshToken }).expect(401);
    // the legitimate holder of the newest token is out too
    const newest = await request(app.getHttpServer()).post("/auth/refresh").send({ refreshToken: second.refreshToken });
    expect(newest.status).toBe(401);
    // and the access token minted before the reuse is rejected (session cut-off)
    await new Promise((r) => setTimeout(r, 1100)); // iat has second resolution
    const me = await request(app.getHttpServer()).get("/me").set("Authorization", `Bearer ${second.accessToken}`);
    expect(me.status).toBe(401);
    expect(me.body.code).toBe("session_stale");
  });

  it("a revoked session stays revoked when the API clock runs ahead of the database", async () => {
    const auth = app.get(AuthService);
    const ahead = new Date(Date.now() + 5_000);
    const first = await auth.login({ email: emailOf("Sky Staff Three"), password: PASSWORD, companySlug: F.slug }, { ip: "198.51.100.77", userAgent: undefined }, ahead);
    await auth.logout(first.refreshToken, ahead);
    const me = await request(app.getHttpServer()).get("/me").set("Authorization", `Bearer ${first.accessToken}`);
    expect([me.status, me.body.code]).toEqual([401, "session_stale"]);
  });

  it("two parallel refreshes with one token: exactly one wins", async () => {
    const first = (await login(emailOf("Mia Manager A")).expect(200)).body;
    const results = await Promise.all([1, 2].map(() => request(app.getHttpServer()).post("/auth/refresh").send({ refreshToken: first.refreshToken })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
  });

  it("rejects unknown, malformed and expired tokens with refresh_invalid", async () => {
    const unknown = await request(app.getHttpServer()).post("/auth/refresh").send({ refreshToken: "a".repeat(43) });
    expect(unknown.status).toBe(401);
    expect(unknown.body.code).toBe("refresh_invalid");
    await request(app.getHttpServer()).post("/auth/refresh").send({ refreshToken: "short" }).expect(400);
    const first = (await login(emailOf("Ana Admin")).expect(200)).body;
    await owner.$executeRaw`UPDATE "refresh_tokens" SET "createdAt" = now() - interval '2 minutes', "expiresAt" = now() - interval '1 minute' WHERE "userId" = ${F.admin}::uuid`;
    const expired = await request(app.getHttpServer()).post("/auth/refresh").send({ refreshToken: first.refreshToken });
    expect(expired.status).toBe(401);
    expect(expired.body.code).toBe("refresh_invalid");
  });

  it("re-reads the user: a deactivated user cannot refresh", async () => {
    const first = (await login(emailOf("Max Manager B")).expect(200)).body;
    await owner.$executeRaw`UPDATE "users" SET "active" = false WHERE "id" = ${F.mgrB}::uuid`;
    const r = await request(app.getHttpServer()).post("/auth/refresh").send({ refreshToken: first.refreshToken });
    expect(r.status).toBe(401);
    await owner.$executeRaw`UPDATE "users" SET "active" = true WHERE "id" = ${F.mgrB}::uuid`;
  });
});

describe("logout", () => {
  it("POST /auth/logout ends that login; the token is dead afterwards, and unknown tokens are a quiet 204", async () => {
    const first = (await login(emailOf("Sam Staff One")).expect(200)).body;
    await request(app.getHttpServer()).post("/auth/logout").send({ refreshToken: first.refreshToken }).expect(204);
    const after = await request(app.getHttpServer()).post("/auth/refresh").send({ refreshToken: first.refreshToken });
    expect(after.status).toBe(401);
    expect(after.body.code).toBe("refresh_invalid"); // not "reused": a stale retry after logout is not a theft signal
    await request(app.getHttpServer()).post("/auth/logout").send({ refreshToken: "z".repeat(43) }).expect(204);
  });

  it("POST /auth/logout-all revokes every login and every earlier access token of the caller only", async () => {
    const a = (await login(emailOf("Sol Staff Two")).expect(200)).body;
    const b = (await login(emailOf("Sol Staff Two")).expect(200)).body;
    const other = (await login(emailOf("Sam Staff One")).expect(200)).body;
    await new Promise((r) => setTimeout(r, 1100));
    await request(app.getHttpServer()).post("/auth/logout-all").set("Authorization", `Bearer ${a.accessToken}`).expect(204);
    for (const t of [a, b]) {
      await request(app.getHttpServer()).post("/auth/refresh").send({ refreshToken: t.refreshToken }).expect(401);
      const me = await request(app.getHttpServer()).get("/me").set("Authorization", `Bearer ${t.accessToken}`);
      expect(me.status).toBe(401);
    }
    const stillOk = await request(app.getHttpServer()).get("/me").set("Authorization", `Bearer ${other.accessToken}`);
    expect(stillOk.body).toMatchObject({ user: { id: F.staffA1 } });
    await request(app.getHttpServer()).post("/auth/logout-all").expect(401);
  });
});
