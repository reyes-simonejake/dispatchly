import { Skeleton } from "@/components/ui/skeleton";
import { BillingTabs } from "./billing-tabs";

/** The top of the Payments and Check-the-books screens: the same switcher and title block as Invoices. */
export function BillingHeader({ title, description }: { title: string; description: string }) {
  return (
    <>
      <BillingTabs />
      <header className="min-w-0">
        <h1 className="text-[1.75rem] leading-tight font-normal tracking-[-0.02em] sm:text-[2rem]">{title}</h1>
        <p className="mt-1.5 max-w-[65ch] text-sm text-muted-foreground text-pretty">{description}</p>
      </header>
    </>
  );
}

/** Skeleton rows in the shape of the dark list, so nothing jumps when they arrive. Sits inside the panel. */
export function RowsSkeleton({ label }: { label: string }) {
  return (
    <div role="status" className="grid gap-1">
      <span className="sr-only">{label}</span>
      {Array.from({ length: 5 }, (_, i) => (
        <div key={i} className="flex h-[4.75rem] items-center justify-between gap-6 px-3">
          <div className="grid gap-2">
            <Skeleton className="h-4 w-36 rounded-md" />
            <Skeleton className="h-3 w-44 rounded-md" />
          </div>
          <Skeleton className="h-4 w-20 rounded-md" />
        </div>
      ))}
    </div>
  );
}

/** The whole Check-the-books screen while the first totals load: the summary card, then the list. */
export function BooksSkeleton() {
  return (
    <>
      <Skeleton className="h-64 rounded-(--radius-card-size) bg-card lg:h-44" />
      <div className="theme-dark glass-smoke rounded-(--radius-card-size) p-3 sm:p-6">
        <RowsSkeleton label="Checking the books…" />
      </div>
    </>
  );
}
