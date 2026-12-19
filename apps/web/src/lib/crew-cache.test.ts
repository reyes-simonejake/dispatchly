import { describe, expect, it } from "vitest";
import type { CrewJobDetail } from "@dispatchly/shared";
import { applyJobAnswer } from "./crew-cache";

const item = (id: string, done: boolean, required = true) => ({ id, label: id, required, done });
const job = (items: ReturnType<typeof item>[], status: CrewJobDetail["status"] = "SCHEDULED") =>
  ({ status, checklist: items, checklistDone: items.filter((i) => i.done).length, requiredRemaining: items.filter((i) => i.required && !i.done).length }) as unknown as CrewJobDetail;

describe("applyJobAnswer", () => {
  const fresh = job([item("a", false), item("b", false), item("c", false)], "IN_PROGRESS");
  const shown = job([item("a", true), item("b", false), item("c", false)]);

  it("keeps a tick that is still being saved when Start answers, and recounts", () => {
    const next = applyJobAnswer(fresh, shown, true);
    expect(next.status).toBe("IN_PROGRESS");
    expect(next.checklist.map((i) => i.done)).toEqual([true, false, false]);
    expect(next.checklistDone).toBe(1);
    expect(next.requiredRemaining).toBe(2);
  });
  it("takes the answer as it is when no tick is in flight", () => {
    expect(applyJobAnswer(fresh, shown, false)).toBe(fresh);
  });
  it("takes the answer when nothing is on screen yet", () => {
    expect(applyJobAnswer(fresh, undefined, true)).toBe(fresh);
  });
  it("keeps an untick in flight too, and steps the screen does not know take the server value", () => {
    const serverHas = job([item("a", true), item("d", true, false)], "IN_PROGRESS");
    const next = applyJobAnswer(serverHas, job([item("a", false)]), true);
    expect(next.checklist.map((i) => i.done)).toEqual([false, true]);
    expect(next.requiredRemaining).toBe(1);
  });
});
