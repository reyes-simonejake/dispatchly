import { Injectable } from "@nestjs/common";
import type { Role, ScheduleCheckKind, ScheduleConflict, ScheduleOverrideInput } from "@dispatchly/shared";
import { extractSqlState } from "../common/db-errors.js";
import { ProblemException } from "../common/problem-details.js";
import { DbContextService, type Tx } from "../db/db-context.service.js";

export interface CheckRow {
  kind: ScheduleCheckKind;
  refId: string | null;
  startsAt: Date;
  endsAt: Date;
}

export interface Person {
  userId: string;
  name: string;
}

const isManager = (role: Role) => role === "ADMIN" || role === "CITY_MANAGER";

/** The 409 for a scheduling conflict. Pure. `overrideAllowed` says whether THIS caller may repeat the request with a reason. */
export function scheduleConflictProblem(conflicts: ScheduleConflict[], role: Role): ProblemException {
  return new ProblemException({
    type: "about:blank",
    title: "Conflict",
    status: 409,
    detail: "Someone is already booked, off shift or on leave for part of this time.",
    code: "schedule_conflict",
    conflicts,
    overrideAllowed: isManager(role),
  });
}

/**
 * The double-booking guard, seen from the API.
 *
 * The database makes a double booking impossible (exclusion constraint on person + time, raising 23P01). This class adds the flow around
 * it: list what is in the way (app_schedule_check also reports approved time off and off-shift time, which the constraint does not
 * enforce), ask a manager for a reason, record the override (app_schedule_override, audited by the database as OVERRIDE), then repeat the
 * SAME statement. The statement runs inside a SAVEPOINT, so a refused attempt never poisons the request transaction.
 */
@Injectable()
export class ScheduleGuard {
  constructor(private readonly db: DbContextService) {}

  /** Conflicts for one person (managers only; the database refuses anyone else with 42501). */
  async check(tx: Tx, userId: string, cityId: string, start: Date, end: Date, excludeJobId?: string): Promise<CheckRow[]> {
    return tx.$queryRaw<CheckRow[]>`
      SELECT "kind", "refId", "startsAt", "endsAt"
        FROM app_schedule_check(${userId}::uuid, ${cityId}::uuid, ${start}::timestamptz, ${end}::timestamptz, ${excludeJobId ?? null}::uuid)`;
  }

  /** Records a manager override and returns its id. `start` and `end` are the JOB's times (the buffer is added by the database). */
  async override(tx: Tx, jobId: string, userId: string, start: Date, end: Date, reason: string): Promise<string> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT app_schedule_override(${jobId}::uuid, ${userId}::uuid, ${start}::timestamptz, ${end}::timestamptz, ${reason}) AS id`;
    return rows[0]!.id;
  }

  /** Runs `attempt` in a savepoint. `ok: false` = the database refused it with 23P01 (the savepoint is rolled back, the transaction is fine). */
  async attempt<T>(tx: Tx, run: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> {
    await tx.$executeRaw`SAVEPOINT schedule_guard`;
    try {
      const value = await run();
      await tx.$executeRaw`RELEASE SAVEPOINT schedule_guard`;
      return { ok: true, value };
    } catch (err) {
      if (extractSqlState(err) !== "23P01") throw err;
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT schedule_guard`;
      return { ok: false };
    }
  }

  /**
   * The whole flow for putting `people` on a job in the window [start, end) (job times, no buffer):
   *   1. every conflict is listed; with none, the statement runs;
   *   2. with conflicts and no `override`: 409 `schedule_conflict` carrying them (and `overrideAllowed`);
   *   3. with conflicts and an `override.reason`: the override is recorded for each person who needs one (managers only: the database
   *      refuses crew), then the SAME statement runs again, and now the guard lets it through.
   * Another booking landing between the check and the statement (23P01) takes the same path once more.
   * Returns the statement's result and the ids of the overrides recorded.
   */
  async run<T>(args: {
    tx: Tx;
    role: Role;
    jobId: string;
    cityId: string;
    start: Date;
    end: Date;
    people: readonly Person[];
    override?: ScheduleOverrideInput | undefined;
    /** The job being moved or already holding the people: its own booking is not a clash. */
    excludeJobId?: string;
    statement: () => Promise<T>;
  }): Promise<{ value: T; overrideIds: string[] }> {
    const { tx, people } = args;
    const overrideIds: string[] = [];
    const overridden = new Set<string>();

    const collect = async (): Promise<ScheduleConflict[]> => {
      const out: ScheduleConflict[] = [];
      for (const p of people) {
        for (const c of await this.check(tx, p.userId, args.cityId, args.start, args.end, args.excludeJobId)) {
          out.push({ userId: p.userId, userName: p.name, kind: c.kind, refId: c.refId, startsAt: c.startsAt.toISOString(), endsAt: c.endsAt.toISOString() });
        }
      }
      return out;
    };
    const applyOverrides = async (conflicts: ScheduleConflict[]): Promise<void> => {
      const reason = args.override!.reason;
      for (const userId of new Set(conflicts.map((c) => c.userId))) {
        if (overridden.has(userId)) continue;
        overrideIds.push(await this.override(tx, args.jobId, userId, args.start, args.end, reason));
        overridden.add(userId);
      }
    };

    const conflicts = await collect();
    if (conflicts.length > 0) {
      if (!args.override) throw scheduleConflictProblem(conflicts, args.role);
      await applyOverrides(conflicts);
    }

    let result = await this.attempt(tx, args.statement);
    if (!result.ok) {
      // Raced: someone booked the slot after our check. Same rule again.
      const fresh = await collect();
      const unresolved = fresh.length > 0 ? fresh : people.map((p) => ({ userId: p.userId, userName: p.name, kind: "DOUBLE_BOOKED" as const, refId: null, startsAt: args.start.toISOString(), endsAt: args.end.toISOString() }));
      if (!args.override) throw scheduleConflictProblem(unresolved, args.role);
      await applyOverrides(unresolved);
      result = await this.attempt(tx, args.statement);
      if (!result.ok) throw scheduleConflictProblem(unresolved, args.role);
    }
    return { value: result.value, overrideIds };
  }
}
