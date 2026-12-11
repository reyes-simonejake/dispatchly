import { Link } from "react-router";
import { Status } from "@/components/status";
import type { NeedsYouItem } from "@/lib/needs-you";
import { cn } from "@/lib/utils";

/**
 * The to-do list on a narrow card. Each row reads top to bottom: how urgent, who, the facts.
 * The whole row is one link; the pill on the right (thumb side) names what happens next.
 * `offset` is the position of the first row in the whole list; `filler` rows are invisible
 * and only hold the height of a short last page.
 */
export function NeedsYouList({ items, offset, filler }: { items: NeedsYouItem[]; offset: number; filler: NeedsYouItem[] }) {
  return (
    <ul aria-label="Needs you now" className="divide-y divide-border">
      {[...items, ...filler].map((it, index) => {
        const ghost = index >= items.length;
        return (
          <li key={ghost ? `ghost-${it.id}` : it.id} aria-hidden={ghost || undefined} className={cn("py-0.5", ghost && "invisible")}>
            <Link
              to={it.href}
              className="flex touch-manipulation items-center gap-4 rounded-xl px-2 py-2.5 outline-none transition-colors hover:bg-(--row-hover) focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset active:bg-(--row-selected)"
            >
              <span className="grid min-w-0 flex-1 justify-items-start gap-1">
                {/* Solid accent only for the top three; the rest read quieter so the first rows stand out. */}
                <Status tone={it.status.tone === "actNow" && offset + index >= 3 ? "atRisk" : it.status.tone} label={it.status.label} className="mb-0.5" />
                <span title={it.name} className="line-clamp-2 max-w-full text-[15px] leading-snug font-medium break-words">
                  {it.name}
                </span>
                <span className="grid max-w-full text-[13px] leading-snug text-muted-foreground">
                  <span title={`${it.what} · ${it.city}`} className="truncate">
                    {it.what} · {it.city}
                  </span>
                  <span className="truncate first-letter:uppercase">{it.state}</span>
                </span>
              </span>
              <span className="grid h-11 min-w-20 shrink-0 place-items-center rounded-full bg-secondary px-4 text-sm font-medium text-secondary-foreground">{it.action}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
