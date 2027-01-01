import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";

/** The top of a record page: the way back, the title, one line under it, and actions. */
export function RecordHeader({ back, backLabel, title, description, actions }: { back: string; backLabel: string; title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="grid gap-3">
      <Link to={back} className="inline-flex h-9 w-fit items-center gap-1.5 rounded-full bg-card pr-3.5 pl-2.5 text-sm font-medium shadow-xs ring-1 ring-border outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:h-11">
        <ArrowLeft aria-hidden className="size-4" />
        {backLabel}
      </Link>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-[1.75rem] leading-tight font-normal tracking-[-0.02em] text-balance break-words sm:text-[2rem]">{title}</h1>
          {description ? <p className="mt-1.5 max-w-[65ch] text-sm text-muted-foreground text-pretty">{description}</p> : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </div>
    </header>
  );
}
