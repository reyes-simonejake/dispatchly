import type { ReactNode } from "react";

interface PageHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}

/**
 * Screen title block (reference: "Good morning, …" / "Invoices"): a 32px regular
 * title, one specific line under it, and actions sitting on the description's
 * baseline at the right. Every left edge lines up with the content column.
 */
export function PageHeader({ title, description, actions }: PageHeaderProps) {
  return (
    <header className="flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between">
      {/* Below 14rem for the title, the actions move to their own line instead of squeezing it. */}
      <div className="min-w-0 sm:min-w-56 sm:flex-1">
        <h1 className="text-[1.75rem] leading-tight font-normal tracking-[-0.02em] text-balance sm:text-[2rem]">{title}</h1>
        {description ? <p className="mt-1.5 max-w-[65ch] text-sm text-muted-foreground text-pretty">{description}</p> : null}
      </div>
      {actions ? (
        // On phones the actions fill their rows: a view switcher spans the width, buttons share one.
        <div className="flex shrink-0 flex-wrap items-center gap-2 max-sm:*:data-[slot=button]:flex-1 max-sm:*:data-[slot=toggle-group]:w-full max-sm:*:data-[slot=toggle-group]:bg-card max-sm:[&_[data-slot=toggle-group-item]]:flex-1">
          {actions}
        </div>
      ) : null}
    </header>
  );
}
