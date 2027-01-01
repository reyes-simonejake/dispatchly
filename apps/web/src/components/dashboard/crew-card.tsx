import { ratio, weekStart, type OperationsReport } from "@dispatchly/shared";
import { useQuery } from "@tanstack/react-query";
import { Download, HardHat } from "lucide-react";
import { Link } from "react-router";
import { queries } from "@/api/queries";
import { PersonAvatar } from "@/components/common/person-avatar";
import { LinkButton } from "@/components/link-button";
import { EmptyState, QueryView } from "@/components/states/states";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { downloadCsv } from "@/lib/csv";
import { formatPercent } from "@/lib/format";
import { addDays, reportToday } from "@/lib/insight-period";
import { hours } from "@/lib/insight-words";
import { useSession } from "@/lib/session";
import { useNow } from "@/lib/use-now";
import { Card } from "./card";

type Person = OperationsReport["crew"][number];

export function CrewRows({ crew }: { crew: Person[] }) {
  return (
    <ul className="crew-list grid gap-x-8 gap-y-4">
      {crew.map((p) => {
        const share = ratio(p.bookedMinutes, p.availableMinutes);
        const words = p.availableMinutes ? `${hours(p.bookedMinutes)} of ${hours(p.availableMinutes)} h booked` : `${hours(p.bookedMinutes)} h booked`;
        return (
          <li key={p.userId} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5">
            <PersonAvatar name={p.name} size="md" className="row-span-2" />
            <span className="min-w-0 truncate text-sm">
              {p.name} <span className="text-muted-foreground nums">· {words}</span>
            </span>
            {share === null ? (
              <span className="text-xs text-muted-foreground">No working hours set</span>
            ) : share > 1 ? (
              <span className="inline-flex h-5 items-center rounded-full bg-primary px-2 text-xs font-medium text-primary-foreground nums">Too busy · {formatPercent(share)}</span>
            ) : (
              <span className="text-xs text-muted-foreground nums">{formatPercent(share)}</span>
            )}
            <span role="img" aria-label={words} className="col-span-2 h-1.5 overflow-hidden rounded-full bg-muted">
              <span className="block h-full origin-left rounded-full bg-foreground transition-transform duration-500 ease-(--ease-out-soft) motion-reduce:transition-none" style={{ transform: `scaleX(${Math.min(1, share ?? 0)})` }} />
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export function downloadCrewCsv(name: string, crew: Person[]) {
  downloadCsv(
    name,
    ["Person", "Hours booked", "Hours they work", "How busy (%)"],
    crew.map((p) => [p.name, hours(p.bookedMinutes), hours(p.availableMinutes), p.availableMinutes ? Math.round((p.bookedMinutes / p.availableMinutes) * 100) : null]),
  );
}

/** This week, Monday to Sunday, whatever period the page is showing. */
export function CrewCard({ cityId }: { cityId: string | null }) {
  const { persona } = useSession();
  const now = useNow();
  const from = weekStart(reportToday(now));
  const query = useQuery(queries.operations(persona.id, { from, to: addDays(from, 6), ...(cityId ? { cityId } : {}) }));
  const crew = query.data?.crew ?? [];
  return (
    <Card
      labelledBy="crew"
      title="How busy your team is this week"
      info="Hours of cleaning booked for each person from Monday to Sunday, out of the hours they work. Over 100% means too much work: move a job to someone else."
      description="Busiest first."
      className="h-full"
      action={
        <div className="flex shrink-0 gap-2">
          {crew.length ? (
            <Button variant="outline" size="icon-sm" aria-label="Download CSV of this week’s hours" onClick={() => downloadCrewCsv("team-this-week.csv", crew)}>
              <Download aria-hidden />
            </Button>
          ) : null}
          <Button asChild variant="outline" size="sm">
            <Link to="/staff">See your team</Link>
          </Button>
        </div>
      }
    >
      <QueryView query={query} what="your team’s hours" loading={<Skeleton className="h-56 rounded-xl" />} empty={null}>
        {(report) =>
          report.crew.length === 0 ? (
            <EmptyState size="panel" icon={HardHat} title="No one on the team yet" description="Add your cleaners and partner teams to see how busy each person is this week." action={<LinkButton to="/staff">Go to team</LinkButton>} />
          ) : (
            <CrewRows crew={report.crew.slice(0, 6)} />
          )
        }
      </QueryView>
    </Card>
  );
}
