import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { SignJWT } from "jose";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../../src/app.module.js";
import { AccessTokenService } from "../../src/auth/access-token.service.js";
import type { Principal } from "../../src/auth/principal.js";
import { APP_CONFIG, type AppConfig } from "../../src/config/config.module.js";
import { PrismaService } from "../../src/db/prisma.service.js";
import { configureApp } from "../../src/setup-app.js";
import { createFakePrisma } from "./fake-prisma.js";

const COMPANY = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const CITY_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SECRET = "http-sec-test-secret-0123456789abcdef";

/** Regression checks at the HTTP edge for SEC-09 (demo header) and the token rules from the Phase 0 handoffs. */
describe("HTTP security edge (no database)", () => {
  let app: INestApplication;
  let tokens: AccessTokenService;
  let config: AppConfig;
  const fake = createFakePrisma();
  let dbUser: Record<string, unknown> | null = null;
  const principal: Principal = { userId: USER, companyId: COMPANY, role: "CITY_MANAGER", cityIds: [CITY_A] };
  const row = (role: string) => ({ id: USER, companyId: COMPANY, name: "Mara Demo", email: "mara@demo.test", role, active: true, cities: [{ cityId: CITY_A }] });

  beforeAll(async () => {
    process.env.DATABASE_URL = "postgresql://unit@localhost:1/none";
    process.env.NODE_ENV = "test";
    process.env.JWT_ACCESS_SECRET = SECRET;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).overrideProvider(PrismaService).useValue(fake.prisma).compile();
    app = moduleRef.createNestApplication({ logger: false });
    config = app.get<AppConfig>(APP_CONFIG);
    configureApp(app, config);
    await app.init();
    tokens = app.get(AccessTokenService);
    fake.tx.user.findFirst.mockImplementation((async () => dbUser) as never);
  });
  afterAll(async () => app?.close());

  it("SEC-09: the API ignores x-demo-persona (no token is still 401, whatever the header says)", async () => {
    for (const persona of ["admin", "ADMIN", "owner", "staff"]) {
      const res = await request(app.getHttpServer()).get("/me").set("x-demo-persona", persona).expect(401);
      expect(res.body.code).toBe("missing_token");
    }
  });

  it("SEC-09: x-demo-persona cannot upgrade a real token's role", async () => {
    dbUser = row("CITY_MANAGER");
    const { token } = await tokens.sign(principal);
    const res = await request(app.getHttpServer()).get("/me").set("Authorization", `Bearer ${token}`).set("x-demo-persona", "admin").expect(200);
    expect(res.body.user.role).toBe("CITY_MANAGER");
    expect(res.body.allCities).toBe(false);
  });

  it("an expired token is 401 token_expired", async () => {
    dbUser = row("CITY_MANAGER");
    const { token } = await tokens.sign(principal, new Date(Date.now() - 3600_000));
    const res = await request(app.getHttpServer()).get("/me").set("Authorization", `Bearer ${token}`).expect(401);
    expect(res.body.code).toBe("token_expired");
  });

  it("a validly signed token claiming role SYSTEM is 401 and never reaches the database", async () => {
    const now = Math.floor(Date.now() / 1000);
    const forged = await new SignJWT({ cid: COMPANY, role: "SYSTEM", cities: [] })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject(USER)
      .setIssuer(config.JWT_ISSUER)
      .setAudience(config.JWT_AUDIENCE)
      .setIssuedAt(now)
      .setExpirationTime(now + 60)
      .sign(new TextEncoder().encode(SECRET));
    fake.prisma.$transaction.mockClear();
    const res = await request(app.getHttpServer()).get("/me").set("Authorization", `Bearer ${forged}`).expect(401);
    expect(res.body.code).toBe("invalid_token");
    expect(fake.prisma.$transaction).not.toHaveBeenCalled();
  });
});
