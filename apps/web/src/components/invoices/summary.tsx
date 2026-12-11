import { BellRing, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import type { Invoice } from "@/api/types";
import { InfoTip } from "@/components/common/info-tip";
import { Button } from "@/components/ui/button";
import { formatMoney } from "@/lib/format";
import type { Lookups } from "@/lib/lookups";
import { cn } from "@/lib/utils";
import { Money } from "./money";
import { balanceOf, DAY, daysBetween, type Seg } from "./shared";

/** "8 customers": opens the list filtered to exactly these invoices. */
function CustomersLink({ names, onShow }: { names: string[]; onShow: () => void }) {
  const count = new Set(names).size;
  if (count === 0) return <span className="text-sm text-muted-foreground">No customers</span>;
  return (
    <button
      type="button"
      onClick={onShow}
      className="inline-flex h-8 items-center gap-1 self-start pointer-coarse:h-11 rounded-full bg-secondary pr-2 pl-3 text-sm outline-none transition-colors hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 nums [&_svg]:size-4"
    >
      {count} {count === 1 ? "customer" : "customers"}
      <ChevronRight aria-hidden />
    </button>
  );
}

interface Bucket {
  label: string;
  minor: number;
  names: string[];
  fill: string;
}

/** Segmented progress bar (one segment per bucket, widths by amount, 2px gaps) and a legend. */
function BucketBar({ buckets, label }: { buckets: Bucket[]; label: string }) {
  const total = buckets.reduce((s, b) => s + b.minor, 0);
  return (
    <div className="grid gap-3">
      <div role="img" aria-label={label} className="flex h-2 gap-0.5 overflow-hidden rounded-full bg-muted">
        {total > 0
          ? buckets
              .filter((b) => b.minor > 0)
              .map((b) => <span key={b.label} className={cn("h-full first:rounded-l-full last:rounded-r-full", b.fill)} style={{ width: `${(b.minor / total) * 100}%` }} />)
          : null}
      </div>
      <dl className="grid gap-1.5">
        {buckets.map((b) => (
          <div key={b.label} className="flex min-w-0 items-center gap-2 text-xs">
            <dt className="flex min-w-0 flex-1 items-center gap-2 text-muted-foreground">
              <span aria-hidden className={cn("size-2.5 shrink-0 rounded-[3px]", b.fill)} />
              <span className="truncate">{b.label}</span>
            </dt>
            <dd className="nums">{formatMoney(b.minor).replace(/\.\d\d$/, "")}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function SummaryColumn({ label, info, value, children, names, onShow }: { label: string; info: string; value: ReactNode; children: ReactNode; names: string[]; onShow: () => void }) {
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="grid gap-2">
        <span className="flex items-center gap-1 text-sm text-muted-foreground">
          {label}
          <InfoTip label={label}>{info}</InfoTip>
        </span>
        <span className="text-[2rem] leading-none font-normal tracking-[-0.02em] whitespace-nowrap">{value}</span>
      </div>
      {children}
      <div className="mt-auto">
        <CustomersLink names={names} onShow={onShow} />
      </div>
    </div>
  );
}

export function Summary({ invoices, now, onRemindOverdue, reminding, lk, onShow }: { invoices: Invoice[]; now: number; onRemindOverdue: () => void; reminding: boolean; lk: Lookups; onShow: (seg: Seg) => void }) {
  const overdue = invoices.filter((i) => i.status === "OVERDUE");
  const due30 = invoices.filter((i) => i.status === "SENT" && Date.parse(i.dueAt) - now <= 30 * DAY);
  const paid = invoices.filter((i) => i.status === "PAID" && i.paidAt);
  const paidRecent = paid.filter((i) => now - Date.parse(i.paidAt ?? "") <= 30 * DAY);
  const sum = (list: Invoice[]) => list.reduce((s, i) => s + i.totalMinor, 0);
  // Owed amounts count only what is still to pay, so a part payment moves the numbers.
  const owed = (list: Invoice[]) => list.reduce((s, i) => s + balanceOf(i), 0);
  const avgDays = paidRecent.length ? Math.round(paidRecent.reduce((s, i) => s + (Date.parse(i.paidAt ?? "") - Date.parse(i.issuedAt)) / DAY, 0) / paidRecent.length) : null;
  const age = (i: Invoice) => daysBetween(i.dueAt, now);
  const inDays = (i: Invoice) => -daysBetween(i.dueAt, now);
  const pick = (list: Invoice[], label: string, fill: string): Bucket => ({ label, minor: owed(list), names: list.map((i) => i.customerName), fill });

  const overdueBuckets = [
    pick(overdue.filter((i) => age(i) <= 7), "Under a week late", "bg-foreground/30"),
    pick(overdue.filter((i) => age(i) > 7 && age(i) <= 21), "1–3 weeks late", "bg-foreground"),
    pick(overdue.filter((i) => age(i) > 21), "Over 3 weeks late", "dot-accent"),
  ];
  const dueBuckets = [
    pick(due30.filter((i) => inDays(i) <= 7), "This week", "bg-foreground"),
    pick(due30.filter((i) => inDays(i) > 7 && inDays(i) <= 14), "Next week", "bg-foreground/55"),
    pick(due30.filter((i) => inDays(i) > 14), "Later", "bg-foreground/25"),
  ];

  // Collected per city: the top city is the one highlighted data point.
  const byCity = lk.cities
    .map((c) => ({ id: c.id, name: c.name, minor: sum(paidRecent.filter((i) => i.cityId === c.id)) }))
    .filter((c) => c.minor > 0)
    .sort((a, b) => b.minor - a.minor)
    .slice(0, 3);

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,2.1fr)_minmax(0,1fr)]">
      <section aria-label="Money owed" className="surface-card grid gap-8 p-5 sm:grid-cols-3 sm:p-6">
        <SummaryColumn
          label="Late payments"
          info="Money customers should already have paid. Lower is better. The longer it waits, the harder it is to collect, so remind the oldest first."
          value={<Money minor={owed(overdue)} />}
          names={overdue.map((i) => i.customerName)}
          onShow={() => onShow("overdue")}
        >
          <BucketBar label={`Overdue by age: ${overdueBuckets.map((b) => `${b.label} ${formatMoney(b.minor)}`).join(", ")}`} buckets={overdueBuckets} />
        </SummaryColumn>
        <SummaryColumn
          label="Coming in soon"
          info="Bills sent that are due in the next 30 days. Not late yet: this is money you can expect soon."
          value={<Money minor={owed(due30)} />}
          names={due30.map((i) => i.customerName)}
          onShow={() => onShow("sent")}
        >
          <BucketBar label={`Due soon: ${dueBuckets.map((b) => `${b.label} ${formatMoney(b.minor)}`).join(", ")}`} buckets={dueBuckets} />
        </SummaryColumn>
        <SummaryColumn
          label="Days to get paid"
          info="How many days customers usually take to pay after you send the bill. You ask for 14 days; fewer is better."
          onShow={() => onShow("paid")}
          value={
            avgDays === null ? (
              <span className="text-muted-foreground">No payments yet</span>
            ) : (
              <span className="nums">
                {avgDays}
                <span className="ml-1 text-[0.5em] text-muted-foreground">days</span>
              </span>
            )
          }
          names={paidRecent.slice(-5).map((i) => i.customerName)}
        >
          <div className="grid gap-2">
            <div role="img" aria-label={`Average ${avgDays ?? 0} days against 14-day terms`} className="relative h-2 rounded-full bg-muted">
              <span className={cn("absolute inset-y-0 left-0 rounded-full", (avgDays ?? 0) > 14 ? "dot-accent" : "bg-foreground")} style={{ width: `${Math.min(100, ((avgDays ?? 0) / 30) * 100)}%` }} />
              <span aria-hidden className="absolute -inset-y-1 w-0.5 rounded-full bg-foreground/40" style={{ left: `${(14 / 30) * 100}%` }} />
            </div>
            <div className="relative h-4 text-xs text-muted-foreground">
              <span className="absolute -translate-x-1/2" style={{ left: `${(14 / 30) * 100}%` }}>
                14-day terms
              </span>
              <span className="absolute right-0">30 d</span>
            </div>
          </div>
        </SummaryColumn>
      </section>
      <section aria-label="Collected" className="surface-card flex flex-col gap-5 p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div className="grid gap-1.5">
            <span className="flex items-center gap-1 text-sm text-muted-foreground">
              Paid to you, last 30 days
              <InfoTip label="Collected">Money customers paid you in the last 30 days, and the cities that paid the most. Higher is better.</InfoTip>
            </span>
            <span className="text-[2rem] leading-none font-normal tracking-[-0.02em]">
              <Money minor={sum(paidRecent)} />
            </span>
          </div>
          <span className="inline-flex h-7 items-center rounded-full bg-secondary px-2.5 text-xs text-muted-foreground nums">{paidRecent.length} paid</span>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {byCity.map((c, i) => (
            <div key={c.id} className={cn("flex min-w-0 flex-col justify-between gap-5 rounded-xl p-3", i === 0 ? "bg-accent-soft" : "bg-muted")}>
              <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                {i === 0 ? <span aria-hidden className="dot-accent size-2 shrink-0 rounded-full" /> : null}
                <span className="truncate">{c.name}</span>
              </span>
              <span className="truncate text-sm font-medium nums">{formatMoney(c.minor).replace(/\.\d\d$/, "")}</span>
            </div>
          ))}
          {byCity.length === 0 ? <p className="col-span-3 text-sm text-muted-foreground">No payments in the last 30 days yet.</p> : null}
        </div>
        <Button variant="ink" className="mt-auto self-start" disabled={overdue.length === 0 || reminding} onClick={onRemindOverdue}>
          <BellRing aria-hidden />
          Remind all late payers ({overdue.length})
        </Button>
      </section>
    </div>
  );
}
