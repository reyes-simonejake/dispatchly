import { BadRequestException, ForbiddenException, type ArgumentsHost, NotFoundException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { describeForLog, PROBLEM_CONTENT_TYPE, ProblemDetailsFilter, ProblemException, safeRequestPath, toProblem } from "../../src/common/problem-details.js";
import { issuesToErrors } from "../../src/common/validation.js";

describe("toProblem", () => {
  it("maps HttpExceptions to status + standard title, keeping a client-safe detail", () => {
    expect(toProblem(new NotFoundException(), "/leads/1").problem).toEqual({ type: "about:blank", title: "Not Found", status: 404, instance: "/leads/1" });
    expect(toProblem(new BadRequestException("Bad cursor")).problem).toMatchObject({ status: 400, title: "Bad Request", detail: "Bad cursor" });
    expect(toProblem(new ForbiddenException()).problem.detail).toBeUndefined();
  });

  it("passes a ProblemException through unchanged (plus instance)", () => {
    const p = { type: "about:blank", title: "Bad Request", status: 400, code: "validation_failed", errors: [{ path: "phone", message: "bad" }] };
    expect(toProblem(new ProblemException(p), "/x").problem).toEqual({ ...p, instance: "/x" });
  });

  it("maps database errors", () => {
    const err = Object.assign(new Error("ignored"), { name: "PrismaClientKnownRequestError", code: "P2002" });
    expect(toProblem(err).problem).toMatchObject({ status: 409, title: "Conflict", code: "unique_violation" });
  });

  it("hides internals of unexpected errors behind a generic 500", () => {
    const { problem, logAsError } = toProblem(new Error("password=hunter2 at db.internal"));
    expect(problem).toMatchObject({ status: 500, title: "Internal Server Error", detail: "Something went wrong on our side." });
    expect(JSON.stringify(problem)).not.toContain("hunter2");
    expect(logAsError).toBe(true);
  });
});

describe("describeForLog", () => {
  it("drops Prisma message and stack (they carry query arguments)", () => {
    const err = Object.assign(new Error("Invalid `prisma.lead.create()` invocation: { phone: '0917 555 0142' }"), {
      name: "PrismaClientKnownRequestError",
      code: "P2002",
    });
    const logged = JSON.stringify(describeForLog(err));
    expect(logged).not.toContain("0917");
    expect(describeForLog(err)).toMatchObject({ name: "PrismaClientKnownRequestError", code: "P2002", sqlState: "23505" });
  });
});

describe("ProblemDetailsFilter", () => {
  it("writes application/problem+json with the status", () => {
    const res = { headersSent: false, status: vi.fn().mockReturnThis(), type: vi.fn().mockReturnThis(), send: vi.fn() };
    const req = { path: "/leads", method: "GET" };
    const host = { switchToHttp: () => ({ getResponse: () => res, getRequest: () => req }) } as unknown as ArgumentsHost;
    new ProblemDetailsFilter().catch(new NotFoundException(), host);
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.type).toHaveBeenCalledWith(PROBLEM_CONTENT_TYPE);
    expect(JSON.parse(res.send.mock.calls[0]![0] as string)).toEqual({ type: "about:blank", title: "Not Found", status: 404, instance: "/leads" });
  });
});

describe("issuesToErrors", () => {
  it("joins paths (including {key} segments) and caps the list", () => {
    expect(issuesToErrors([{ message: "Required", path: ["source", { key: "channel" }] }, { message: "Bad" }])).toEqual([
      { path: "source.channel", message: "Required" },
      { path: "", message: "Bad" },
    ]);
    expect(issuesToErrors(Array.from({ length: 500 }, () => ({ message: "x" })))).toHaveLength(50);
  });
});

describe("safeRequestPath (SEC-31)", () => {
  const token = ["quote", "link", "a".repeat(24)].join("-"); // a made-up link secret, built so it does not look like a key
  it("uses the matched route pattern, never the raw token", () => {
    expect(safeRequestPath({ path: `/quotes/public/${token}`, baseUrl: "", route: { path: "/quotes/public/:token" } })).toBe("/quotes/public/:token");
  });
  it("masks long non-id segments when no route matched, and keeps ids and short words", () => {
    const id = "0d000000-0000-4000-8000-000000000004";
    expect(safeRequestPath({ path: `/storage/local/${token}`, baseUrl: "" })).toBe("/storage/local/:redacted");
    expect(safeRequestPath({ path: `/jobs/${id}/photos`, baseUrl: "" })).toBe(`/jobs/${id}/photos`);
    expect(safeRequestPath(undefined)).toBeUndefined();
  });
});
