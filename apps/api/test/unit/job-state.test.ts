import type { JobStatus, Role } from "@dispatchly/shared";
import { describe, expect, it } from "vitest";
import { allowedActions, checklistProgress, judgeReopen, judgeTransition, requiredRemaining } from "../../src/jobs/job-state.js";

const STATUSES: JobStatus[] = ["SCHEDULED", "IN_PROGRESS", "DONE", "PAID", "CANCELLED"];
const ROLES: Role[] = ["ADMIN", "CITY_MANAGER", "STAFF", "SUBCONTRACTOR"];

describe("job state machine", () => {
  it.each(ROLES)("%s can start and finish one step at a time", (role) => {
    expect(judgeTransition("SCHEDULED", "IN_PROGRESS", role)).toEqual({ ok: true });
    expect(judgeTransition("IN_PROGRESS", "DONE", role)).toEqual({ ok: true });
  });
  it.each(ROLES)("%s cannot skip SCHEDULED to DONE", (role) => {
    expect(judgeTransition("SCHEDULED", "DONE", role)).toMatchObject({ ok: false, status: 409, code: "job_invalid_transition" });
  });
  it("cannot go back, except a manager's reopen", () => {
    expect(judgeTransition("IN_PROGRESS", "SCHEDULED", "ADMIN")).toMatchObject({ ok: false, code: "job_invalid_transition" });
    expect(judgeTransition("DONE", "SCHEDULED", "ADMIN")).toMatchObject({ ok: false });
    expect(judgeTransition("DONE", "IN_PROGRESS", "CITY_MANAGER")).toEqual({ ok: true });
  });
  it.each(["STAFF", "SUBCONTRACTOR"] as Role[])("%s cannot reopen or cancel", (role) => {
    expect(judgeTransition("DONE", "IN_PROGRESS", role)).toMatchObject({ ok: false, status: 403, code: "job_reopen_forbidden" });
    expect(judgeTransition("SCHEDULED", "CANCELLED", role)).toMatchObject({ ok: false, status: 403 });
  });
  it("managers cancel from SCHEDULED or IN_PROGRESS only", () => {
    expect(judgeTransition("SCHEDULED", "CANCELLED", "CITY_MANAGER")).toEqual({ ok: true });
    expect(judgeTransition("IN_PROGRESS", "CANCELLED", "ADMIN")).toEqual({ ok: true });
    expect(judgeTransition("DONE", "CANCELLED", "ADMIN")).toMatchObject({ ok: false, code: "job_invalid_transition" });
  });
  it("PAID and CANCELLED are final for everyone", () => {
    for (const from of ["PAID", "CANCELLED"] as JobStatus[]) {
      for (const to of STATUSES) for (const role of ROLES) expect(judgeTransition(from, to, role)).toMatchObject({ ok: false, status: 409, code: "job_closed" });
    }
  });
  it("nobody reaches PAID through this API", () => {
    for (const from of STATUSES) for (const role of ROLES) expect(judgeTransition(from, "PAID", role).ok).toBe(false);
  });
  it("lists what the board may offer", () => {
    expect(allowedActions("SCHEDULED", "CITY_MANAGER")).toEqual(["start", "cancel"]);
    expect(allowedActions("IN_PROGRESS", "CITY_MANAGER")).toEqual(["finish", "cancel"]);
    expect(allowedActions("DONE", "ADMIN")).toEqual(["reopen"]);
    expect(allowedActions("DONE", "STAFF")).toEqual([]);
    expect(allowedActions("SCHEDULED", "STAFF")).toEqual(["start"]);
  });
});

describe("checklist rule", () => {
  const items = [{ required: true, done: true }, { required: true, done: false }, { required: false, done: false }];
  it("DONE is blocked by open REQUIRED items only", () => {
    expect(requiredRemaining(items)).toBe(1);
    expect(requiredRemaining([{ required: false, done: false }])).toBe(0);
    expect(requiredRemaining([])).toBe(0);
  });
  it("reports progress", () => expect(checklistProgress(items)).toEqual({ done: 1, total: 3, requiredRemaining: 1 }));
});

describe("judgeReopen", () => {
  it("lets a manager reopen a DONE job only", () => {
    for (const role of ["ADMIN", "CITY_MANAGER"] as Role[]) expect(judgeReopen("DONE", role)).toEqual({ ok: true });
  });
  it.each(["SCHEDULED", "IN_PROGRESS"] as JobStatus[])("%s is a 409 job_invalid_transition, never a start", (status) => {
    expect(judgeReopen(status, "ADMIN")).toMatchObject({ ok: false, status: 409, code: "job_invalid_transition" });
  });
  it.each(["PAID", "CANCELLED"] as JobStatus[])("%s is final (409 job_closed)", (status) => {
    expect(judgeReopen(status, "CITY_MANAGER")).toMatchObject({ ok: false, status: 409, code: "job_closed" });
  });
  it.each(["STAFF", "SUBCONTRACTOR"] as Role[])("%s is always 403, whatever the status", (role) => {
    for (const status of STATUSES) expect(judgeReopen(status, role)).toMatchObject({ ok: false, status: 403, code: "job_reopen_forbidden" });
  });
});
