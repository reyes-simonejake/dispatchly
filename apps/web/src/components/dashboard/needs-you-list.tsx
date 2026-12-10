import { Link } from "react-router";
import { Status } from "@/components/status";
import type { NeedsYouItem } from "@/lib/needs-you";
import { cn } from "@/lib/utils";

/** How many rows a phone shows before "See all". */
export const LIST_LIMIT = 5;

/**
 * The to-do list on a narrow card. Each row reads top to bottom: how urgent, who, the facts.
 * The whole row is one link; the pill on the right (thumb side) names what happens next.
 */
export function NeedsYouList({ items, showAll }: { items: NeedsYouItem[]; showAll: boolean }) {
  return (
    <ul aria-label="Needs you now" className="divide-y divide-border">
      {items.map((it, index) => (
        <li key={it.id} className={cn("py-0.5", !showAll && index >= LIST_LIMIT && "hidden")}>
          <Link
            to={it.href}
            className="flex touch-manipulation items-center gap-4 rounded-xl px-2 py-2.5 outline-none transition-colors hover:bg-(--row-hover) focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset active:bg-(--row-selected)"
          >
            <span className="grid min-w-0 flex-1 justify-items-start gap-1">
              {/* Solid accent only for the top three; the rest read quieter so the first rows stand out. */}
              <Status tone={it.status.tone === "actNow" && index >= 3 ? "atRisk" : it.status.tone} label={it.status.label} className="mb-0.5" />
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
      ))}
    </ul>
  );
}
