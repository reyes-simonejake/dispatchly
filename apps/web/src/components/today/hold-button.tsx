import { CheckCircle2 } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";

const HOLD_MS = 1200;

/**
 * Press and hold to confirm (finishing a job can't be tapped by accident in a pocket).
 * Works with a finger, a mouse, and Space/Enter held down. The fill shows progress;
 * letting go early cancels. With reduced motion the fill is replaced by a countdown.
 */
export function HoldButton({ onConfirm, disabled, children, doneLabel }: { onConfirm: () => void; disabled?: boolean; children: ReactNode; doneLabel: string }) {
  const [progress, setProgress] = useState(0);
  const [done, setDone] = useState(false);
  const helpId = useId();
  const raf = useRef(0);
  const start = useRef(0);
  const reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  const tick = (t: number) => {
    const p = Math.min(1, (t - start.current) / HOLD_MS);
    setProgress(p);
    if (p < 1) raf.current = requestAnimationFrame(tick);
    else {
      setDone(true);
      navigator.vibrate?.(30);
      onConfirm();
    }
  };
  const begin = () => {
    if (disabled || done || start.current) return;
    start.current = performance.now();
    raf.current = requestAnimationFrame(tick);
  };
  const cancel = () => {
    cancelAnimationFrame(raf.current);
    start.current = 0;
    if (!done) setProgress(0);
  };
  const left = Math.ceil(((1 - progress) * HOLD_MS) / 1000 * 10) / 10;
  return (
    <button
      type="button"
      disabled={disabled}
      aria-describedby={helpId}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        begin();
      }}
      onPointerUp={cancel}
      onPointerCancel={cancel}
      onPointerLeave={cancel}
      onKeyDown={(e) => {
        if ((e.key === " " || e.key === "Enter") && !e.repeat) {
          e.preventDefault();
          begin();
        }
      }}
      onKeyUp={(e) => (e.key === " " || e.key === "Enter") && cancel()}
      onContextMenu={(e) => e.preventDefault()}
      className={cn(
        "relative isolate h-14 w-full touch-none overflow-hidden rounded-full bg-primary text-base font-medium text-primary-foreground outline-none select-none transition-[scale] focus-visible:ring-3 focus-visible:ring-ring/50 active:scale-[0.98] disabled:opacity-50",
      )}
    >
      <span aria-hidden className="absolute inset-0 -z-10 origin-left bg-ink/90" style={{ transform: `scaleX(${reduced ? 0 : progress})` }} />
      <span className={cn("relative inline-flex items-center gap-2 transition-colors", progress > 0.5 && !reduced && "text-ink-foreground")}>
        <CheckCircle2 aria-hidden className="size-5" />
        {done ? doneLabel : progress > 0 ? (reduced ? `Keep holding… ${left}s` : "Keep holding…") : children}
      </span>
      <span id={helpId} className="sr-only">
        Press and hold for about one second.
      </span>
    </button>
  );
}
