import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

const DONE_KEY = "dispatchly.tour-done";

const STEPS = [
  { target: "nav", title: "Your pages", body: "Everything lives here: inquiries, jobs, the calendar, bills and your team." },
  { target: "search", title: "Find or do anything", body: "Press ⌘K (Ctrl K on Windows) to jump to a page, find a customer or add an inquiry without the mouse." },
  { target: "updates", title: "Updates", body: "New inquiries, people waiting too long and late payments show up here. Click one to go straight to it." },
  { target: "help", title: "Help is here", body: "Take this tour again or see the keyboard shortcuts. You can also press ? at any time." },
];

/** True once, for someone who has never finished or skipped the tour. */
export function shouldAutoStartTour() {
  try {
    return localStorage.getItem(DONE_KEY) === null;
  } catch {
    return false;
  }
}

function visibleTarget(name: string): HTMLElement | null {
  for (const el of document.querySelectorAll<HTMLElement>(`[data-tour="${name}"]`)) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return el;
  }
  return null;
}

/**
 * A short first-visit tour: a ring around one real control and a card beside it.
 * Skippable at every step (Skip, or Escape); steps whose control is hidden at this
 * screen size are left out. Reopen from the Help menu.
 */
export function Tour({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [index, setIndex] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const steps = open ? STEPS.filter((s) => visibleTarget(s.target)) : [];
  const step = steps[Math.min(index, steps.length - 1)];

  const finish = useCallback(() => {
    try {
      localStorage.setItem(DONE_KEY, "1");
    } catch {
      // Not stored: the tour may show again next visit.
    }
    setIndex(0);
    onClose();
  }, [onClose]);

  useLayoutEffect(() => {
    if (!open || !step) return;
    const measure = () => setRect(visibleTarget(step.target)?.getBoundingClientRect() ?? null);
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [open, step]);

  useEffect(() => {
    if (!open) return;
    cardRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && finish();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, index, finish]);

  if (!open || !step || !rect) return null;
  const pad = 6;
  const cardW = 320;
  const below = rect.bottom + 180 < window.innerHeight;
  const rightOfTarget = rect.right + cardW + 24 < window.innerWidth && rect.height > 200;
  const top = rightOfTarget ? Math.max(12, rect.top) : below ? rect.bottom + 14 : Math.max(12, rect.top - 14 - 180);
  const left = rightOfTarget ? rect.right + 16 : Math.min(window.innerWidth - cardW - 12, Math.max(12, rect.left + rect.width / 2 - cardW / 2));
  const last = index >= steps.length - 1;
  return (
    <div className="fixed inset-0 z-[60]" role="presentation">
      <div
        aria-hidden
        className="pointer-events-none fixed rounded-[1.25rem] ring-2 ring-foreground transition-[top,left,width,height] duration-(--duration-base) ease-(--ease-out-soft) motion-reduce:transition-none"
        style={{ top: rect.top - pad, left: rect.left - pad, width: rect.width + pad * 2, height: rect.height + pad * 2, boxShadow: "0 0 0 9999px rgb(15 18 25 / 0.45)" }}
      />
      <div
        ref={cardRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        aria-describedby="tour-body"
        className="fixed grid gap-3 rounded-(--radius-card-size) bg-popover p-5 text-popover-foreground shadow-pop outline-none animate-in fade-in-0 zoom-in-95 duration-200"
        style={{ top, left, width: cardW }}
      >
        <p className="text-xs text-muted-foreground nums">
          {index + 1} of {steps.length}
        </p>
        <h2 id="tour-title" className="text-base font-medium">
          {step.title}
        </h2>
        <p id="tour-body" className="text-sm text-muted-foreground">
          {step.body}
        </p>
        <div className="flex items-center justify-between gap-2 pt-1">
          <Button variant="ghost" size="sm" onClick={finish}>
            Skip the tour
          </Button>
          <div className="flex gap-2">
            {index > 0 ? (
              <Button variant="outline" size="sm" onClick={() => setIndex(index - 1)}>
                Back
              </Button>
            ) : null}
            <Button size="sm" autoFocus onClick={() => (last ? finish() : setIndex(index + 1))}>
              {last ? "Done" : "Next"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
