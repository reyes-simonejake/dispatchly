import { useQuery } from "@tanstack/react-query";
import { Inbox } from "lucide-react";
import { Link } from "react-router";
import { queries } from "@/api/queries";
import { AnimatedNumber } from "@/components/common/animated-number";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { Lookups } from "@/lib/lookups";
import { useSession } from "@/lib/session";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";
import { Card } from "./card";

/** The lead inbox at a glance: how many wait, how many are late, which city, one action. */
export function WaitingCard({ waiting, quiet, lk, cityId, serviceId, targetMinutes }: { waiting: { leads: number; late: number }; /** Nothing has ever arrived. */ quiet: boolean; lk: Lookups; cityId: string | null; serviceId: string | null; targetMinutes: number }) {
  const { persona } = useSession();
  const now = useNow();
  const leads = useQuery(queries.leads({ personaId: persona.id, cityId }));
  const open = (leads.data?.items ?? []).filter((l) => (l.status === "NEW" || l.status === "ASSIGNED") && (!serviceId || l.serviceId === serviceId));
  const cities = lk.cities
    .map((c) => {
      const mine = open.filter((l) => l.cityId === c.id);
      return { id: c.id, name: c.name, open: mine.length, late: mine.filter((l) => l.slaDueAt !== null && Date.parse(l.slaDueAt) < now).length };
    })
    .filter((c) => c.open > 0)
    .sort((a, b) => b.late - a.late || b.open - a.open);
  return (
    <Card
      labelledBy="open-leads"
      className="h-full"
      title="People waiting for a reply"
      info={`People who asked about a cleaning and haven’t heard back yet, right now. Try to reply within ${targetMinutes} minutes: the faster you reply, the more of them book.`}
    >
      <div className="grid gap-2">
        <p className="flex items-baseline gap-2">
          <AnimatedNumber value={waiting.leads} format={(n) => String(Math.round(n))} className="text-[2.75rem] leading-none tracking-[-0.02em]" />
          <span className="text-sm text-muted-foreground">{waiting.leads === 1 ? "person" : "people"} waiting</span>
        </p>
        {waiting.late > 0 ? (
          <Status tone="actNow" label={`${waiting.late} waited more than ${targetMinutes} min`} className="justify-self-start" />
        ) : quiet ? (
          <Status tone="normal" label="No inquiries yet" />
        ) : (
          <Status tone="done" label={`Everyone heard back within ${targetMinutes} min`} />
        )}
      </div>
      <Button asChild variant="ink" className="justify-self-start">
        <Link to={waiting.late > 0 ? "/leads?seg=overdue" : "/leads"}>
          <Inbox aria-hidden />
          {waiting.late > 0 ? `Reply to the ${waiting.late} waiting longest` : "See all inquiries"}
        </Link>
      </Button>
      <div className="grid gap-2">
        <p className="text-xs text-muted-foreground">In each city</p>
        {leads.isPending ? (
          <Skeleton className="h-28 rounded-xl" />
        ) : leads.isError ? (
          <p className="rounded-xl bg-muted p-3 text-sm text-muted-foreground">We couldn’t load the cities. Open Inquiries to see who is waiting.</p>
        ) : cities.length === 0 ? (
          <p className="rounded-xl bg-muted p-3 text-sm text-muted-foreground">{quiet ? "Inquiries will show here by city as they arrive." : "Nobody is waiting in any city."}</p>
        ) : (
          <ul className="grid gap-1">
            {cities.slice(0, 5).map((c) => (
              <li key={c.id}>
                <Link
                  to={`/leads?q=${encodeURIComponent(c.name)}`}
                  className="flex h-10 items-center gap-3 rounded-lg px-3 text-sm outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:h-11"
                >
                  <span className="min-w-0 flex-1 truncate">{c.name}</span>
                  <span className="text-muted-foreground nums">{c.open} waiting</span>
                  <span className={cn("inline-flex w-16 items-center justify-end gap-1.5 nums", c.late ? "font-medium" : "text-muted-foreground")}>
                    {c.late ? <span aria-hidden className="dot-accent size-2 rounded-full" /> : null}
                    {c.late ? `${c.late} late` : "on time"}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}
