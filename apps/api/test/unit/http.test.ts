import { Body, Controller, Get, type INestApplication, Module, Param, Post, Req } from "@nestjs/common";
import type { Request } from "express";
import { Test } from "@nestjs/testing";
import { CreateLeadInput, Uuid } from "@dispatchly/shared";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AppModule } from "../../src/app.module.js";
import { AccessTokenService } from "../../src/auth/access-token.service.js";
import { CityScoped, Public, Roles } from "../../src/auth/decorators.js";
import { AuditExempt } from "../../src/common/audited.js";
import type { Principal } from "../../src/auth/principal.js";
import { APP_CONFIG, type AppConfig } from "../../src/config/config.module.js";
import { DbContextService } from "../../src/db/db-context.service.js";
import { PrismaService } from "../../src/db/prisma.service.js";
import { configureApp } from "../../src/setup-app.js";
import { createFakePrisma } from "./fake-prisma.js";

const COMPANY = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const CITY_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CITY_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

/** Test-only routes that exercise the global pipe and guards the way Phase 2 modules will. */
@Controller("probe")
class ProbeController {
  constructor(private readonly db: DbContextService) {}

  @Post("leads")
  @AuditExempt()
  create(@Body({ schema: CreateLeadInput }) body: CreateLeadInput) {
    return { name: body.name, channel: body.source.channel };
  }

  @Get("ip")
  @Public()
  ip(@Req() req: Request) {
    return { ip: req.ip };
  }

  @Get("cities/:cityId")
  @Roles("ADMIN", "CITY_MANAGER")
  @CityScoped({ from: "param", key: "cityId" })
  city(@Param("cityId", { schema: Uuid }) cityId: string) {
    return { cityId, role: this.db.context.role, cities: this.db.context.cityIds };
  }
}
@Module({ controllers: [ProbeController] })
class ProbeModule {}

describe("HTTP pipeline (no database)", () => {
  let app: INestApplication;
  let tokens: AccessTokenService;
  const fake = createFakePrisma();
  /** The users row the database returns for the caller. bearer() makes it match the token it signs. */
  let dbUser: Record<string, unknown> | null = null;
  const bearer = async (p: Partial<Principal> = {}) => {
    const principal: Principal = { userId: USER, companyId: COMPANY, role: "CITY_MANAGER", cityIds: [CITY_A], ...p };
    dbUser = {
      id: principal.userId, companyId: principal.companyId, name: "Mara Demo", email: "mara@demo.test", role: principal.role, active: true,
      cities: principal.cityIds.map((cityId) => ({ cityId })),
    };
    return `Bearer ${(await tokens.sign(principal)).token}`;
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = "postgresql://unit@localhost:1/none";
    process.env.NODE_ENV = "test";
    process.env.JWT_ACCESS_SECRET = "http-test-secret-0123456789abcdef";
    process.env.OPENAPI_ENABLED = "true";
    process.env.CORS_ORIGINS = "http://localhost:5173";
    const moduleRef = await Test.createTestingModule({ imports: [AppModule, ProbeModule] })
      .overrideProvider(PrismaService)
      .useValue(fake.prisma)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app, app.get<AppConfig>(APP_CONFIG));
    await app.init();
    tokens = app.get(AccessTokenService);
  });
  afterAll(async () => app?.close());
  beforeEach(() => {
    fake.calls.length = 0;
    fake.prisma.$transaction.mockClear();
    dbUser = null;
    fake.tx.user.findFirst.mockReset();
    fake.tx.user.findFirst.mockImplementation((async () => dbUser) as never);
  });

  describe("health", () => {
    it("GET /health is public and needs no database", async () => {
      const res = await request(app.getHttpServer()).get("/health").expect(200);
      expect(res.body).toEqual({ status: "ok" });
      expect(fake.prisma.$transaction).not.toHaveBeenCalled();
      expect(res.headers["x-powered-by"]).toBeUndefined();
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
    });

    it("GET /health/ready reports the database", async () => {
      expect((await request(app.getHttpServer()).get("/health/ready").expect(200)).body).toEqual({ status: "ok", checks: { database: "up" } });
      fake.prisma.$transaction.mockRejectedValueOnce(new Error("ECONNREFUSED"));
      expect((await request(app.getHttpServer()).get("/health/ready").expect(503)).body).toEqual({ status: "error", checks: { database: "down" } });
    });
  });

  describe("authentication", () => {
    it("denies by default with a problem-details 401", async () => {
      const res = await request(app.getHttpServer()).get("/me").expect(401);
      expect(res.headers["content-type"]).toMatch(/application\/problem\+json/);
      expect(res.body).toMatchObject({ status: 401, title: "Unauthorized", code: "missing_token", instance: "/me" });
      expect(fake.prisma.$transaction).not.toHaveBeenCalled();
    });

    it("rejects a bad token", async () => {
      const res = await request(app.getHttpServer()).get("/me").set("Authorization", "Bearer a.b.c").expect(401);
      expect(res.body.code).toBe("invalid_token");
    });

    it("GET /me runs in an RLS transaction built from the token", async () => {
      const res = await request(app.getHttpServer()).get("/me").set("Authorization", await bearer()).expect(200);
      expect(res.body.user).toEqual({ id: USER, companyId: COMPANY, name: "Mara Demo", email: "mara@demo.test", role: "CITY_MANAGER", cityIds: [CITY_A] });
      expect(res.body.allCities).toBe(false);
      expect(fake.calls[0]).toEqual({ kind: "unsafe", sql: 'SET LOCAL ROLE "dispatchly_app"' });
      expect(fake.calls[1]!.values).toEqual([COMPANY, USER, "CITY_MANAGER", CITY_A, "10000", "10000"]);
    });

    it("GET /me is 401 when the user is gone or inactive", async () => {
      const token = await bearer();
      dbUser = null;
      expect((await request(app.getHttpServer()).get("/me").set("Authorization", token).expect(401)).body.code).toBe("session_stale");
    });
  });

  /** SEC-10: a token whose role, cities or active state no longer match the database is refused on EVERY route. */
  describe("stale token re-validation", () => {
    const probe = () => request(app.getHttpServer()).get(`/probe/cities/${CITY_A}`);

    it("re-reads the caller inside the request transaction, after the RLS context is set", async () => {
      await probe().set("Authorization", await bearer()).expect(200);
      expect(fake.tx.user.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: USER, companyId: COMPANY, deletedAt: null } }),
      );
      expect(fake.calls.map((c) => c.kind)).toEqual(["unsafe", "raw"]);
    });

    it.each([
      ["deactivated", (u: Record<string, unknown>) => ({ ...u, active: false })],
      ["demoted", (u: Record<string, unknown>) => ({ ...u, role: "STAFF" })],
      ["removed from the city", (u: Record<string, unknown>) => ({ ...u, cities: [] })],
      ["deleted", () => null],
    ])("401 session_stale when the user was %s after the token was issued", async (_label, change) => {
      const token = await bearer();
      dbUser = change(dbUser!);
      const res = await probe().set("Authorization", token).expect(401);
      expect(res.body).toMatchObject({ status: 401, code: "session_stale", detail: "Sign in to continue." });
    });

    it("still allows a token that is narrower than the user's current cities", async () => {
      const token = await bearer();
      dbUser = { ...dbUser!, cities: [{ cityId: CITY_A }, { cityId: CITY_B }] };
      await probe().set("Authorization", token).expect(200);
    });
  });

  describe("role and city guard", () => {
    it("allows a manager into their own city", async () => {
      const res = await request(app.getHttpServer()).get(`/probe/cities/${CITY_A}`).set("Authorization", await bearer()).expect(200);
      expect(res.body).toEqual({ cityId: CITY_A, role: "CITY_MANAGER", cities: [CITY_A] });
    });

    it("forbids manager A from city B before any query runs", async () => {
      const res = await request(app.getHttpServer()).get(`/probe/cities/${CITY_B}`).set("Authorization", await bearer()).expect(403);
      expect(res.body).toMatchObject({ status: 403, code: "city_forbidden" });
      expect(fake.prisma.$transaction).not.toHaveBeenCalled();
    });

    it("forbids a role outside @Roles", async () => {
      const res = await request(app.getHttpServer()).get(`/probe/cities/${CITY_A}`).set("Authorization", await bearer({ role: "SUBCONTRACTOR" })).expect(403);
      expect(res.body.code).toBe("role_forbidden");
    });

    it("lets an admin into any city", async () => {
      await request(app.getHttpServer()).get(`/probe/cities/${CITY_B}`).set("Authorization", await bearer({ role: "ADMIN", cityIds: [] })).expect(200);
    });
  });

  describe("validation with the shared Zod contract", () => {
    const lead = { name: "  Lito Halimbawa ", phone: "+63 917 555 0100", cityId: CITY_A, serviceId: CITY_B, source: { channel: "GOOGLE_ADS" } };

    it("hands the handler the parsed (trimmed) value", async () => {
      const res = await request(app.getHttpServer()).post("/probe/leads").set("Authorization", await bearer()).send(lead).expect(201);
      expect(res.body).toEqual({ name: "Lito Halimbawa", channel: "GOOGLE_ADS" });
    });

    it("returns 400 problem details with field errors", async () => {
      const res = await request(app.getHttpServer())
        .post("/probe/leads")
        .set("Authorization", await bearer())
        .send({ ...lead, phone: "nope", source: { channel: "TIKTOK" } })
        .expect(400);
      expect(res.headers["content-type"]).toMatch(/application\/problem\+json/);
      expect(res.body).toMatchObject({ status: 400, title: "Bad Request", code: "validation_failed" });
      expect([...new Set(res.body.errors.map((e: { path: string }) => e.path))].sort()).toEqual(["phone", "source.channel"]);
    });

    it("validates path params", async () => {
      await request(app.getHttpServer()).get("/probe/cities/not-a-uuid").set("Authorization", await bearer({ role: "ADMIN" })).expect(400);
    });

    it("answers malformed JSON with a 400 problem", async () => {
      const res = await request(app.getHttpServer())
        .post("/probe/leads")
        .set("Authorization", await bearer())
        .set("Content-Type", "application/json")
        .send("{bad json")
        .expect(400);
      expect(res.body.status).toBe(400);
    });
  });

  describe("errors and docs", () => {
    it("unknown routes are 404 problems (after auth)", async () => {
      const res = await request(app.getHttpServer()).get("/nope").set("Authorization", await bearer()).expect(404);
      expect(res.body).toMatchObject({ status: 404, title: "Not Found" });
    });

    it("serves the OpenAPI document with the contract schemas", async () => {
      const res = await request(app.getHttpServer()).get("/docs/openapi.json").expect(200);
      expect(Object.keys(res.body.paths)).toEqual(expect.arrayContaining(["/health", "/health/ready", "/me"]));
      expect(res.body.components.schemas.ProblemDetails).toBeDefined();
      const body = res.body.paths["/probe/leads"].post.requestBody.content["application/json"].schema;
      expect(JSON.stringify(body)).toContain("GOOGLE_ADS");
    });

    it("ignores X-Forwarded-For by default (TRUST_PROXY=0, SEC-15)", async () => {
      const res = await request(app.getHttpServer()).get("/probe/ip").set("X-Forwarded-For", "203.0.113.9").expect(200);
      expect(res.body.ip).not.toBe("203.0.113.9");
      expect(app.getHttpAdapter().getInstance().get("trust proxy")).toBe(0);
    });

    it("CORS allows only configured origins", async () => {
      const ok = await request(app.getHttpServer()).get("/health").set("Origin", "http://localhost:5173");
      expect(ok.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
      const bad = await request(app.getHttpServer()).get("/health").set("Origin", "https://evil.example");
      expect(bad.headers["access-control-allow-origin"]).toBeUndefined();
    });
  });
});
