/**
 * Two-step sign-in against a real database, including the replay guard (app_totp_consume_step). Its own app, so the
 * per-address login limit is not shared with auth.int.test.ts.
 */
import { randomBytes } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { encryptTotpSecret, totpCode, totpStep } from "../../src/auth/totp.js";
import { bootApp } from "./app.js";
import { cleanup, emailOf, F, ownerClient, PASSWORD, seedFixtures } from "./support.js";

const owner: PrismaClient = ownerClient();
const TOTP_KEY = randomBytes(32).toString("base64");
/** Obviously fake, low-entropy base32 so the secret scanner does not mistake the fixture for a real credential. */
const TOTP_SECRET = "AB234567".repeat(4);
let app: INestApplication;
let close: () => Promise<void>;

const login = (email: string, password = PASSWORD, extra: Record<string, unknown> = {}) =>
  request(app.getHttpServer()).post("/auth/login").send({ email, password, ...extra });

beforeAll(async () => {
  await seedFixtures(owner);
  ({ app, close } = await bootApp((b) => b, { TOTP_ENCRYPTION_KEY: TOTP_KEY }));
});
afterAll(async () => {
  await close();
  await cleanup(owner);
  await owner.$disconnect();
});

describe("POST /auth/login with 2FA", () => {
  it("asks for the code, refuses a wrong one, accepts a right one once (replay is refused)", async () => {
    const enc = encryptTotpSecret(TOTP_SECRET, F.staffA3, TOTP_KEY);
    await owner.$executeRaw`UPDATE "users" SET "totpSecretEnc" = ${enc}, "totpLastStep" = NULL WHERE "id" = ${F.staffA3}::uuid`;
    const email = emailOf("Sky Staff Three");
    // wrong password says nothing about 2FA
    expect((await login(email, "not-the-password")).body.code).toBe("invalid_credentials");
    expect((await login(email)).body).toMatchObject({ status: 401, code: "totp_required" });
    const step = totpStep(new Date());
    const wrong = totpCode(TOTP_SECRET, step + 100);
    expect((await login(email, PASSWORD, { totp: wrong })).body.code).toBe("totp_invalid");
    const code = totpCode(TOTP_SECRET, step);
    await login(email, PASSWORD, { totp: code }).expect(200);
    expect((await login(email, PASSWORD, { totp: code })).body).toMatchObject({ status: 401, code: "totp_invalid" });
    const audit = await owner.auditLog.findFirstOrThrow({ where: { entityId: F.staffA3, action: "LOGIN" } });
    expect(audit.after).toEqual({ method: "password+totp" });
  });
});
