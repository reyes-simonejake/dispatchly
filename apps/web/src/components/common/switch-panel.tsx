import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * The content under a set of tabs. When `value` changes:
 *   - the new content fades in and slides 12px from the side you moved towards
 *     (left-to-right order from `order`; without it, a plain crossfade), 200ms ease-out
 *   - the height animates from the old content's height to the new one, so nothing
 *     below jumps.
 * Only transform and opacity animate on the content; the wrapper's height is the one
 * deliberate layout animation. Reduced motion: instant swap, no height animation.
 * Used by every segmented control: dashboard tabs, list segments, invoice tabs.
 */
export function SwitchPanel({
  value,
  order,
  children,
  className,
  animateHeight = true,
}: {
  value: string;
  order?: string[];
  children: ReactNode;
  className?: string;
  /** Off where the panel fills a stretched card (charts); the content keeps its own height. */
  animateHeight?: boolean;
}) {
  // `switched` stays false on first mount, so the route's own enter animation isn't doubled.
  const [shown, setShown] = useState({ value, dir: 0, switched: false });
  if (shown.value !== value) {
    const from = order?.indexOf(shown.value) ?? -1;
    const to = order?.indexOf(value) ?? -1;
    setShown({ value, dir: from === -1 || to === -1 ? 0 : Math.sign(to - from), switched: true });
  }

  // Follow the content's height (tab switch, rows added by a live update, page change).
  const inner = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el || !animateHeight) return;
    const ro = new ResizeObserver(([entry]) => entry && setHeight(Math.ceil(entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height)));
    ro.observe(el);
    return () => ro.disconnect();
    // The keyed content remounts on each switch, so observe the new element.
  }, [shown.value, animateHeight]);

  return (
    <div className={cn("switch-panel min-w-0", animateHeight && "switch-panel-height", className)} style={animateHeight && height !== null ? { height } : undefined}>
      <div
        ref={inner}
        key={shown.value}
        data-dir={shown.dir}
        data-switched={shown.switched ? "" : undefined}
        className={cn("switch-panel-content", !animateHeight && "flex flex-1 flex-col")}
      >
        {children}
      </div>
    </div>
  );
}
