import type { ReactNode } from "react";
import { InfoTip } from "@/components/common/info-tip";
import { cn } from "@/lib/utils";

/** A dashboard card: title (+ ⓘ), one line of context, an action on the right. */
export function Card({ title, info, description, action, children, className, labelledBy }: { title: string; info?: ReactNode; description?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; labelledBy: string }) {
  return (
    <section aria-labelledby={labelledBy} className={cn("surface-card flex min-w-0 flex-col gap-5 p-5 sm:p-6", className)}>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid min-w-0 gap-1">
          <h2 id={labelledBy} className="flex items-center gap-1.5 text-lg leading-tight font-normal">
            {title}
            {info ? <InfoTip label={title}>{info}</InfoTip> : null}
          </h2>
          {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}
