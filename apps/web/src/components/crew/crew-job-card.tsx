import { ListChecks, MapPin } from "lucide-react";
import { Link } from "react-router";
import type { CrewJobView } from "@dispatchly/shared";
import { JobStatusLabel } from "@/components/status";
import { formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";

const nb = (s: string) => s.replace(/\s/g, " ");
export const addressText = (a: CrewJobView["address"]) => [a.line1, a.line2, a.postcode].filter(Boolean).join(", ") || "No address yet";

/**
 * One job as the crew sees it: time, kind of cleaning, where, how far along. By design this holds no price, no customer
 * and no other crew: the view type has no field for them.
 */
export function CrewJobCard({ job, action, highlight }: { job: CrewJobView; action?: React.ReactNode; highlight?: boolean }) {
  const address = addressText(job.address);
  return (
    <li className={cn("surface-card flex min-w-0 flex-col gap-3 p-4 sm:p-5", job.status === "IN_PROGRESS" && "ring-2 ring-ink", (job.status === "DONE" || job.status === "PAID") && "bg-card/60", highlight && "ring-2 ring-ink")} data-testid="crew-job">
      <Link to={`/today/${job.id}`} className="group/card grid min-w-0 gap-2 rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
        <div className="flex items-start justify-between gap-3">
          <div className="grid min-w-0 gap-0.5">
            <span className="text-xl font-normal tracking-[-0.02em] nums sm:text-2xl">
              <span className="whitespace-nowrap">{nb(formatTime(job.scheduledStart))}</span> to <span className="whitespace-nowrap">{nb(formatTime(job.scheduledEnd))}</span>
            </span>
            <span className="truncate text-sm text-muted-foreground">{job.serviceName}</span>
          </div>
          <JobStatusLabel status={job.status} />
        </div>
        <span className="flex min-w-0 items-start gap-1.5 text-sm">
          <MapPin aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <span className="line-clamp-2 min-w-0 break-words" title={address}>
            {address}
          </span>
        </span>
        {job.checklistTotal > 0 ? (
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground nums">
            <ListChecks aria-hidden className="size-3.5" />
            {job.checklistDone} of {job.checklistTotal} steps ticked
            {job.requiredRemaining > 0 && job.status === "IN_PROGRESS" ? ` · ${job.requiredRemaining} required left` : ""}
          </span>
        ) : null}
        <span className="sr-only">Open this job</span>
      </Link>
      {action}
    </li>
  );
}
