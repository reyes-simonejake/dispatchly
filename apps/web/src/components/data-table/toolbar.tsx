import { Search, X } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";

export interface Segment {
  value: string;
  label: string;
  count?: number;
}

const COUNT = new Intl.NumberFormat("en-PH");
/** Room the selected tab keeps from either edge of a scrolled strip: the width of the fade. */
const EDGE = 28;

/** Scrolls only the strip (never the page) so `el` is clear of the faded edges. */
function reveal(strip: HTMLElement, el: HTMLElement) {
  const left = el.offsetLeft - EDGE;
  const right = el.offsetLeft + el.offsetWidth + EDGE - strip.clientWidth;
  if (strip.scrollLeft > left) strip.scrollLeft = left;
  else if (strip.scrollLeft < right) strip.scrollLeft = right;
}

/**
 * Segmented tabs with counts (the CRM shot's "Draft 3 · Unpaid 5"): toggle buttons
 * (`aria-pressed`) with arrow-key movement from Radix. The selected one is solid ink,
 * drawn as one indicator that slides between items. Always one row: when it is wider
 * than its space it scrolls sideways, fades the edge that has more behind it and keeps
 * the selection in view. 36px high with a mouse, 44px targets on touch screens.
 */
export function SegmentTabs({
  segments,
  value,
  onChange,
  label,
  noun,
  className,
}: {
  segments: Segment[];
  value: string;
  onChange: (v: string) => void;
  label: string;
  /** What the counts count, as [one, many], so a screen reader hears "Today, 3 jobs". */
  noun?: [string, string];
  className?: string;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [indicator, setIndicator] = useState<{ x: number; w: number } | null>(null);
  const [fade, setFade] = useState({ start: false, end: false });
  const measureFade = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;
    const start = root.scrollLeft > 1;
    const end = root.scrollLeft + root.clientWidth < root.scrollWidth - 1;
    setFade((f) => (f.start === start && f.end === end ? f : { start, end }));
  }, []);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const measure = () => {
      const active = root.querySelector<HTMLElement>('[data-state="on"]');
      setIndicator(active ? { x: active.offsetLeft, w: active.offsetWidth } : null);
      if (active) reveal(root, active);
      measureFade();
    };
    const ro = new ResizeObserver(measure); // also fires once on observe
    ro.observe(root);
    // Items change width on their own too: a count ticks up, the web font arrives.
    root.querySelectorAll("button").forEach((b) => ro.observe(b));
    measure();
    return () => ro.disconnect();
  }, [value, segments.length, measureFade]);
  const mask =
    fade.start || fade.end
      ? `linear-gradient(to right, ${fade.start ? "transparent" : "#000"}, #000 ${EDGE}px, #000 calc(100% - ${EDGE}px), ${fade.end ? "transparent" : "#000"})`
      : undefined;
  return (
    <ToggleGroup
      ref={rootRef}
      type="single"
      value={value}
      onValueChange={(v) => v && onChange(v)}
      // A group of toggle buttons (Radix would call it a radio group).
      role="group"
      aria-label={label}
      spacing={0}
      onScroll={measureFade}
      onFocus={(e) => e.target !== e.currentTarget && reveal(e.currentTarget, e.target)}
      style={{ maskImage: mask }}
      className={cn(
        "relative h-9 max-w-full min-w-0 justify-start gap-0.5 overflow-x-auto overflow-y-hidden overscroll-x-contain rounded-full bg-muted px-1 [scrollbar-width:none] pointer-coarse:h-11",
        className,
      )}
    >
      {indicator ? (
        <span
          aria-hidden
          className="pointer-events-none absolute top-1 bottom-1 left-0 rounded-full bg-ink transition-[transform,width] duration-(--duration-base) ease-(--ease-out-soft) motion-reduce:transition-none"
          style={{ transform: `translateX(${indicator.x}px)`, width: indicator.w }}
        />
      ) : null}
      {segments.map((s) => {
        const on = s.value === value;
        return (
          <ToggleGroupItem
            key={s.value}
            value={s.value}
            // A pressed button, not Radix's default radio: these switch what is on screen.
            role={undefined}
            aria-checked={undefined}
            aria-pressed={on}
            className={cn(
              "relative z-10 h-full shrink-0 gap-1.5 pointer-coarse:min-w-11 rounded-full! border-0 bg-transparent! px-3 text-sm leading-none font-medium whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-0 focus-visible:inset-ring-2 focus-visible:inset-ring-ring data-[state=on]:text-ink-foreground",
              !indicator && "data-[state=on]:bg-ink!",
            )}
          >
            {s.count === undefined ? (
              s.label
            ) : (
              <>
                {/* Read as one phrase ("Today, 3 jobs"); the two visual parts are for the eyes. */}
                <span className="sr-only">{`${s.label}, ${COUNT.format(s.count)}${noun ? ` ${noun[s.count === 1 ? 0 : 1]}` : ""}`}</span>
                <span aria-hidden>{s.label}</span>
                <span
                  aria-hidden
                  className="grid h-5 min-w-5 place-items-center rounded-full bg-card px-1.5 text-[11px] leading-none text-foreground transition-colors nums in-data-[state=on]:bg-ink-foreground/20 in-data-[state=on]:text-ink-foreground"
                >
                  {COUNT.format(s.count)}
                </span>
              </>
            )}
          </ToggleGroupItem>
        );
      })}
    </ToggleGroup>
  );
}

/** Search box: types into local state, writes to the URL 200ms after typing stops. */
/** `label` is what a screen reader hears; `placeholder` is the (possibly shorter) hint in the box. */
export function SearchInput({ value, onChange, placeholder, label = placeholder, maxLength }: { value: string; onChange: (v: string) => void; placeholder: string; label?: string; maxLength?: number }) {
  const id = useId();
  const [draft, setDraft] = useState(value);
  // Keep the box in step when the URL changes from elsewhere (Back, Clear filters).
  const [synced, setSynced] = useState(value);
  if (value !== synced) {
    setSynced(value);
    setDraft(value);
  }
  useEffect(() => {
    if (draft === value) return;
    const t = window.setTimeout(() => onChange(draft), 200);
    return () => window.clearTimeout(t);
  }, [draft, value, onChange]);

  return (
    <div className="relative w-full sm:w-64">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <input
        id={id}
        type="search"
        data-table-search=""
        aria-keyshortcuts="/"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && draft) {
            e.preventDefault();
            setDraft("");
          }
        }}
        placeholder={placeholder.endsWith("…") ? placeholder : `${placeholder}…`}
        autoComplete="off"
        spellCheck={false}
        maxLength={maxLength}
        className="h-9 w-full rounded-lg border border-border bg-card pr-8 pl-9 pointer-coarse:h-11 text-sm outline-none text-ellipsis placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-search-cancel-button]:hidden"
      />
      {draft ? null : (
        <kbd aria-hidden className="pointer-events-none absolute top-1/2 right-2 hidden h-5 min-w-5 -translate-y-1/2 place-items-center rounded-md border border-border bg-muted px-1 font-sans text-[11px] text-muted-foreground lg:grid">
          /
        </kbd>
      )}
      {draft ? (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => setDraft("")}
          className="absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 pointer-coarse:right-0 pointer-coarse:size-11 place-items-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 [&_svg]:block [&_svg]:size-3.5"
        >
          <X aria-hidden />
        </button>
      ) : null}
    </div>
  );
}

const ANY = "__any";

/** A labelled select for one filter (owner, crew). Same 36px height as the search box. */
export function FilterSelect({
  label,
  value,
  onChange,
  options,
  anyLabel,
  className,
}: {
  label: string;
  value: string | null;
  onChange: (v: string | null) => void;
  options: Array<{ value: string; label: string }>;
  anyLabel: string;
  className?: string;
}) {
  return (
    <Select value={value ?? ANY} onValueChange={(v) => onChange(v === ANY ? null : v)}>
      <SelectTrigger aria-label={label} className={cn("h-9! w-full rounded-lg pointer-coarse:h-11! border-border bg-card sm:w-44", className)}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="end">
        <SelectItem value={ANY}>{anyLabel}</SelectItem>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
