import type { JobStatus, Role } from "@dispatchly/shared";

export type TransitionVerdict =
  | { ok: true }
  | { ok: false; status: 403 | 409; code: "job_invalid_transition" | "job_reopen_forbidden" | "job_closed" | "role_forbidden"; detail: string };

const isManager = (role: Role): boolean => role === "ADMIN" || role === "CITY_MANAGER";

/** Forward moves, one step at a time. PAID is reached only through a payment (Phase 4), never through this API. */
const NEXT: Readonly<Record<JobStatus, readonly JobStatus[]>> = {
  SCHEDULED: ["IN_PROGRESS", "CANCELLED"],
  IN_PROGRESS: ["DONE", "CANCELLED"],
  DONE: ["IN_PROGRESS"], // reopen
  PAID: [],
  CANCELLED: [],
};

/**
 * Pure. May this role move a job from `from` to `to`? Mirrors the database trigger (jobs_state_machine + jobs_field_guard):
 * SCHEDULED to IN_PROGRESS to DONE, one step at a time (no skipping, no going back except a manager's reopen), crew cannot cancel or reopen.
 * The database still has the last word; this gives a clear error code before the statement is tried.
 */
export function judgeTransition(from: JobStatus, to: JobStatus, role: Role): TransitionVerdict {
  if (from === "PAID" || from === "CANCELLED") {
    return { ok: false, status: 409, code: "job_closed", detail: from === "PAID" ? "This job is paid and cannot change." : "This job was cancelled." };
  }
  if (!NEXT[from].includes(to)) {
    return { ok: false, status: 409, code: "job_invalid_transition", detail: `A job cannot move from ${from} to ${to}. Move it one step at a time.` };
  }
  if (from === "DONE" && to === "IN_PROGRESS" && !isManager(role)) {
    return { ok: false, status: 403, code: "job_reopen_forbidden", detail: "Only a manager can reopen a finished job." };
  }
  if (to === "CANCELLED" && !isManager(role)) {
    return { ok: false, status: 403, code: "role_forbidden", detail: "Only a manager can cancel a job." };
  }
  return { ok: true };
}

export interface ChecklistState {
  required: boolean;
  done: boolean;
}

/** Pure. How many REQUIRED items are still open. DONE needs 0. */
export function requiredRemaining(items: readonly ChecklistState[]): number {
  return items.filter((i) => i.required && !i.done).length;
}

/** Pure. Progress for the crew screen: ticked of total (all items). */
export function checklistProgress(items: readonly ChecklistState[]): { done: number; total: number; requiredRemaining: number } {
  return { done: items.filter((i) => i.done).length, total: items.length, requiredRemaining: requiredRemaining(items) };
}

/** Pure. The manager actions a status allows, for the board (what the UI may offer). */
export function allowedActions(status: JobStatus, role: Role): Array<"start" | "finish" | "cancel" | "reopen"> {
  const out: Array<"start" | "finish" | "cancel" | "reopen"> = [];
  if (judgeTransition(status, "IN_PROGRESS", role).ok) out.push(status === "DONE" ? "reopen" : "start");
  if (judgeTransition(status, "DONE", role).ok) out.push("finish");
  if (judgeTransition(status, "CANCELLED", role).ok) out.push("cancel");
  return out;
}

/**
 * Pure. May this role reopen a job in this status? Only a manager, and only a DONE job. SCHEDULED and IN_PROGRESS are not "reopenable"
 * (starting a job has its own route); PAID and CANCELLED are final. Checked before anything else so a reopen never starts a job.
 */
export function judgeReopen(status: JobStatus, role: Role): TransitionVerdict {
  if (!isManager(role)) return { ok: false, status: 403, code: "job_reopen_forbidden", detail: "Only a manager can reopen a finished job." };
  if (status === "DONE") return { ok: true };
  if (status === "PAID" || status === "CANCELLED") return judgeTransition(status, "IN_PROGRESS", role);
  return { ok: false, status: 409, code: "job_invalid_transition", detail: `Only a finished job can be reopened. This one is ${status === "SCHEDULED" ? "scheduled" : "in progress"}.` };
}
