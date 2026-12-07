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
    <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <h1 className="text-[1.75rem] leading-tight font-normal tracking-[-0.02em] text-balance sm:text-[2rem]">{title}</h1>
        {description ? <p className="mt-1.5 max-w-[65ch] text-sm text-muted-foreground text-pretty">{description}</p> : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}
