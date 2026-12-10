import { Search, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";

export interface Segment {
  value: string;
  label: string;
  count?: number;
}

/**
 * Segmented tabs with counts (the CRM shot's "Draft 3 · Unpaid 5"). Radix ToggleGroup
 * gives arrow-key movement; the active segment is solid ink, drawn as one indicator
 * that slides between items (transform only) instead of jumping.
 */
export function SegmentTabs({ segments, value, onChange, label, className }: { segments: Segment[]; value: string; onChange: (v: string) => void; label: string; className?: string }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [indicator, setIndicator] = useState<{ x: number; w: number } | null>(null);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const measure = () => {
      const active = root.querySelector<HTMLElement>('[data-state="on"]');
      setIndicator(active ? { x: active.offsetLeft, w: active.offsetWidth } : null);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    return () => ro.disconnect();
  }, [value, segments.length]);
  return (
    <ToggleGroup
      ref={rootRef}
      type="single"
      value={value}
      onValueChange={(v) => v && onChange(v)}
      aria-label={label}
      spacing={0}
      className={cn("relative h-9 max-w-full shrink-0 gap-0.5 overflow-x-auto rounded-full bg-muted p-1 [scrollbar-width:none]", className)}
    >
      {indicator ? (
        <span
          aria-hidden
          className="pointer-events-none absolute top-1 bottom-1 left-0 rounded-full bg-ink transition-[transform,width] duration-(--duration-base) ease-(--ease-out-soft) motion-reduce:transition-none"
          style={{ transform: `translateX(${indicator.x}px)`, width: indicator.w }}
        />
      ) : null}
      {segments.map((s) => (
        <ToggleGroupItem
          key={s.value}
          value={s.value}
          aria-label={s.count === undefined ? undefined : `${s.label}, ${s.count}`}
          className={cn(
            "relative z-10 h-7 shrink-0 gap-2 rounded-full! bg-transparent! px-3 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground data-[state=on]:text-ink-foreground",
            !indicator && "data-[state=on]:bg-ink!",
          )}
        >
          {s.label}
          {s.count === undefined ? null : (
            <span
              aria-hidden
              className="grid h-[1.125rem] min-w-[1.125rem] place-items-center rounded-full bg-card px-1.5 text-[11px] leading-none text-foreground transition-colors nums in-data-[state=on]:bg-ink-foreground/20 in-data-[state=on]:text-ink-foreground"
            >
              {s.count}
            </span>
          )}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

/** Search box: types into local state, writes to the URL 200ms after typing stops. */
export function SearchInput({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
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
        {placeholder}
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
        className="h-9 w-full rounded-lg border border-border bg-card pr-8 pl-9 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 [&::-webkit-search-cancel-button]:hidden"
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
          className="absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 place-items-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 [&_svg]:block [&_svg]:size-3.5"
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
      <SelectTrigger aria-label={label} className={cn("h-9! w-full rounded-lg border-border bg-card sm:w-44", className)}>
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
