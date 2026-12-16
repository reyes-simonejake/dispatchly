import { ListChecks, Lock, MapPin } from "lucide-react";
import { Link } from "react-router";
import type { CrewJobView } from "@dispatchly/shared";
import { JobStatusLabel } from "@/components/status";
import { formatDateTime, formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";

const nb = (s: string) => s.replace(/\s/g, " ");
export const addressText = (a: NonNullable<CrewJobView["address"]>) => [a.line1, a.line2, a.postcode].filter(Boolean).join(", ") || "No address yet";

/**
 * Why the address is not on screen (SEC-32). The hours come from the server's own window (start minus opensAt), never a hardcoded number.
 * `ended` = the window has closed; otherwise it simply has not opened yet.
 */
export function hiddenSiteNote(job: Pick<CrewJobView, "scheduledStart" | "site">, now = Date.now()) {
  const { opensAt, closesAt } = job.site;
  const ended = closesAt !== null && Date.parse(closesAt) <= now;
  if (ended) return { ended, title: "No longer available", detail: "The address is hidden after a job ends, to protect the customer's privacy." };
  const hours = Math.round((Date.parse(job.scheduledStart) - Date.parse(opensAt)) / 3_600_000);
  return {
    ended,
    title: hours > 0 ? `Address shows ${hours} hours before the job` : "Address shows shortly before the job",
    detail: `Available from ${formatDateTime(opensAt)}.`,
  };
}

/**
 * One job as the crew sees it: time, kind of cleaning, where, how far along. By design this holds no price, no customer
 * and no other crew: the view type has no field for them.
 */
export function CrewJobCard({ job, action, highlight }: { job: CrewJobView; action?: React.ReactNode; highlight?: boolean }) {
  const address = job.address ? addressText(job.address) : null;
  const hidden = address === null ? hiddenSiteNote(job) : null;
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
        {hidden ? (
          <span className="flex min-w-0 items-start gap-1.5 text-sm text-muted-foreground" data-testid="crew-address-hidden">
            <Lock aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span className="min-w-0 break-words">
              {hidden.title}
              <span className="block text-xs">{hidden.detail}</span>
            </span>
          </span>
        ) : (
          <span className="flex min-w-0 items-start gap-1.5 text-sm">
            <MapPin aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <span className="line-clamp-2 min-w-0 break-words" title={address ?? undefined}>
              {address}
            </span>
          </span>
        )}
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
