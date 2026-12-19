import type { CrewJobDetail } from "@dispatchly/shared";

/**
 * Applies a server answer (Start, Finish, a note) to the job on screen without undoing ticks that are still being saved.
 * The answer only knows the ticks the server had when it replied, so while a tick is in flight the steps keep the
 * on-screen `done` value and the counts are worked out again. With nothing in flight the answer is taken as it is.
 */
export function applyJobAnswer(fresh: CrewJobDetail, onScreen: CrewJobDetail | undefined, tickInFlight: boolean): CrewJobDetail {
  if (!tickInFlight || !onScreen) return fresh;
  const shown = new Map(onScreen.checklist.map((i) => [i.id, i.done]));
  const checklist = fresh.checklist.map((i) => ({ ...i, done: shown.get(i.id) ?? i.done }));
  return { ...fresh, checklist, checklistDone: checklist.filter((i) => i.done).length, requiredRemaining: checklist.filter((i) => i.required && !i.done).length };
}
