import { describe, expect, it, vi } from "vitest";
import { ProblemException } from "../../src/common/problem-details.js";
import { ScheduleGuard, scheduleConflictProblem } from "../../src/scheduling/schedule-guard.js";

const U1 = "0a000000-0000-4000-8000-000000000001";
const U2 = "0a000000-0000-4000-8000-000000000002";
const JOB = "0b000000-0000-4000-8000-000000000001";
const CITY = "0c000000-0000-4000-8000-000000000001";
const start = new Date("2026-12-15T01:00:00Z");
const end = new Date("2026-12-15T03:00:00Z");
const clash = { kind: "DOUBLE_BOOKED" as const, refId: JOB, startsAt: start, endsAt: end };
const exclusion = () => Object.assign(new Error('PostgresError { code: "23P01", message: "user is already booked" }'), { code: "P2010", meta: { code: "23P01" } });

/** A transaction handle that records savepoints and answers the two database functions from a script. */
function fakeTx(script: { checks: Array<Array<typeof clash>>; overrides?: string[] }) {
  const log: string[] = [];
  const checks = [...script.checks];
  const overrides = [...(script.overrides ?? ["ov1", "ov2"])];
  const sql = (strings: TemplateStringsArray) => strings.join("?");
  const tx = {
    $executeRaw: vi.fn(async (strings: TemplateStringsArray) => {
      log.push(sql(strings).trim());
      return 0;
    }),
    $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
      const text = sql(strings);
      if (text.includes("app_schedule_check")) return checks.shift() ?? [];
      if (text.includes("app_schedule_override")) {
        log.push("override");
        return [{ id: overrides.shift() }];
      }
      throw new Error("unexpected query");
    }),
  };
  return { tx: tx as never, log };
}

const guard = new ScheduleGuard({} as never);
const people = [{ userId: U1, name: "Sam" }];
const base = { role: "CITY_MANAGER" as const, jobId: JOB, cityId: CITY, start, end, people };

describe("ScheduleGuard.run", () => {
  it("no conflict: runs the statement once inside a savepoint, no override", async () => {
    const { tx, log } = fakeTx({ checks: [[]] });
    const statement = vi.fn(async () => "created");
    const r = await guard.run({ ...base, tx, statement });
    expect(r).toEqual({ value: "created", overrideIds: [] });
    expect(statement).toHaveBeenCalledTimes(1);
    expect(log).toEqual(["SAVEPOINT schedule_guard", "RELEASE SAVEPOINT schedule_guard"]);
  });

  it("conflict and no reason: 409 schedule_conflict listing who and when, and the statement never runs", async () => {
    const { tx } = fakeTx({ checks: [[clash]] });
    const statement = vi.fn();
    const err = await guard.run({ ...base, tx, statement }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProblemException);
    const p = (err as ProblemException).problem;
    expect(p).toMatchObject({ status: 409, code: "schedule_conflict", overrideAllowed: true });
    expect(p.conflicts).toEqual([{ userId: U1, userName: "Sam", kind: "DOUBLE_BOOKED", refId: JOB, startsAt: start.toISOString(), endsAt: end.toISOString() }]);
    expect(statement).not.toHaveBeenCalled();
  });

  it("conflict with a reason: records the override first, then repeats the SAME statement", async () => {
    const { tx, log } = fakeTx({ checks: [[clash]] });
    const statement = vi.fn(async () => "ok");
    const r = await guard.run({ ...base, tx, override: { reason: "Covering a sick day" }, statement });
    expect(r.overrideIds).toEqual(["ov1"]);
    expect(log).toEqual(["override", "SAVEPOINT schedule_guard", "RELEASE SAVEPOINT schedule_guard"]);
    expect(statement).toHaveBeenCalledTimes(1);
  });

  it("one override per person who needs one", async () => {
    const { tx } = fakeTx({ checks: [[clash], [], [clash]] });
    const r = await guard.run({ ...base, tx, people: [{ userId: U1, name: "Sam" }, { userId: U2, name: "Sol" }, { userId: "0a000000-0000-4000-8000-000000000003", name: "Sky" }], override: { reason: "Needed on site" }, statement: async () => 1 });
    expect(r.overrideIds).toHaveLength(2);
  });

  it("a race (the database refuses with 23P01 after a clean check): rolls back to the savepoint and takes the conflict path", async () => {
    const { tx, log } = fakeTx({ checks: [[], [clash]] });
    const statement = vi.fn(async () => {
      throw exclusion();
    });
    const err = await guard.run({ ...base, tx, statement }).catch((e: unknown) => e);
    expect((err as ProblemException).problem).toMatchObject({ status: 409, code: "schedule_conflict" });
    expect(log).toEqual(["SAVEPOINT schedule_guard", "ROLLBACK TO SAVEPOINT schedule_guard"]);
  });

  it("a race with a reason: overrides, retries once, succeeds", async () => {
    const { tx, log } = fakeTx({ checks: [[], [clash]] });
    let calls = 0;
    const statement = vi.fn(async () => {
      if (++calls === 1) throw exclusion();
      return "ok";
    });
    const r = await guard.run({ ...base, tx, override: { reason: "Customer insisted" }, statement });
    expect(r).toEqual({ value: "ok", overrideIds: ["ov1"] });
    expect(log).toEqual(["SAVEPOINT schedule_guard", "ROLLBACK TO SAVEPOINT schedule_guard", "override", "SAVEPOINT schedule_guard", "RELEASE SAVEPOINT schedule_guard"]);
  });

  it("any other error passes through untouched (and leaves the savepoint to the request rollback)", async () => {
    const { tx } = fakeTx({ checks: [[]] });
    await expect(guard.run({ ...base, tx, statement: async () => { throw new Error("boom"); } })).rejects.toThrow("boom");
  });
});

describe("scheduleConflictProblem", () => {
  it("only managers may override: STAFF and subcontractors are told they cannot", () => {
    const c = [{ userId: U1, userName: "Sam", kind: "TIME_OFF" as const, refId: null, startsAt: start.toISOString(), endsAt: end.toISOString() }];
    expect(scheduleConflictProblem(c, "ADMIN").problem.overrideAllowed).toBe(true);
    expect(scheduleConflictProblem(c, "CITY_MANAGER").problem.overrideAllowed).toBe(true);
    expect(scheduleConflictProblem(c, "STAFF").problem.overrideAllowed).toBe(false);
    expect(scheduleConflictProblem(c, "SUBCONTRACTOR").problem.overrideAllowed).toBe(false);
  });
});
