import type { JobStatus } from "@dispatchly/shared";

/** The forward path a job takes. PAID is set by a payment (Phase 4), never dragged. CANCELLED has its own action. */
const FORWARD: Partial<Record<JobStatus, JobStatus>> = { SCHEDULED: "IN_PROGRESS", IN_PROGRESS: "DONE" };

export type MoveVerdict =
  | { ok: true; kind: "forward"; to: "IN_PROGRESS" | "DONE" }
  | { ok: true; kind: "reopen"; to: "IN_PROGRESS" }
  | { ok: false; reason: string };

const NAMES: Record<JobStatus, string> = { SCHEDULED: "Booked", IN_PROGRESS: "Cleaning now", DONE: "Finished", PAID: "Paid", CANCELLED: "Cancelled" };

/** What dropping a card from one column onto another means. Mirrors the API's one-step machine; the API still decides. */
export function judgeMove(from: JobStatus, to: JobStatus, isManager: boolean): MoveVerdict {
  if (from === to) return { ok: false, reason: "That job is already there." };
  if (from === "CANCELLED") return { ok: false, reason: "A cancelled job can’t be moved." };
  if (from === "PAID") return { ok: false, reason: "A paid job is closed." };
  if (to === "PAID") return { ok: false, reason: "A job becomes Paid when its invoice is paid, not by moving it." };
  if (to === "CANCELLED") return { ok: false, reason: "Cancel a job from its details, so you can say why." };
  if (from === "DONE" && to === "IN_PROGRESS") {
    return isManager ? { ok: true, kind: "reopen", to: "IN_PROGRESS" } : { ok: false, reason: "Only a manager can reopen a finished job." };
  }
  const next = FORWARD[from];
  if (next === to) return { ok: true, kind: "forward", to: next as "IN_PROGRESS" | "DONE" };
  return { ok: false, reason: `Jobs move one step at a time. “${NAMES[from]}” goes to “${NAMES[next ?? from]}” first.` };
}

export interface ChecklistLike {
  id: string;
  label: string;
  required: boolean;
  done: boolean;
}

/** Required steps still open. DONE is blocked until this is empty. */
export const openRequired = <T extends ChecklistLike>(items: readonly T[]): T[] => items.filter((i) => i.required && !i.done);
export const checklistProgress = (items: readonly ChecklistLike[]) => ({ done: items.filter((i) => i.done).length, total: items.length });

/** The line under a disabled Finish button. Null when finishing is allowed. */
export function finishBlockedMessage(remaining: number): string | null {
  if (remaining <= 0) return null;
  return remaining === 1 ? "Tick the 1 required step left to finish." : `Tick the ${remaining} required steps left to finish.`;
}
