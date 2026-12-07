import { type ReactNode, useEffect, useRef, useState } from "react";

const reduced = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const easeOut = (t: number) => 1 - (1 - t) ** 3;

/**
 * A number that counts to its new value (~400 ms, ease-out) when the data changes,
 * so live updates read as movement rather than a flicker. Tabular figures keep the
 * width steady; reduced motion shows the final value at once.
 */
export function AnimatedNumber({ value, format, label, className }: { value: number; format: (n: number) => ReactNode; label?: string; className?: string }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  const raf = useRef(0);

  useEffect(() => {
    const start = from.current;
    if (start === value || reduced()) {
      from.current = value;
      raf.current = requestAnimationFrame(() => setShown(value));
      return () => cancelAnimationFrame(raf.current);
    }
    const t0 = performance.now();
    const step = (t: number) => {
      const p = Math.min(1, (t - t0) / 400);
      const v = start + (value - start) * easeOut(p);
      setShown(p === 1 ? value : v);
      from.current = v;
      if (p < 1) raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf.current);
  }, [value]);

  return (
    <span className={className} style={{ fontVariantNumeric: "tabular-nums" }}>
      <span aria-hidden>{format(shown)}</span>
      <span className="sr-only">{label ?? format(value)}</span>
    </span>
  );
}
