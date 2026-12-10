import type { InboxLead } from "@dispatchly/shared";
import { AlertCircle, CircleCheck, Timer, UserRound } from "lucide-react";
import { useEffect, useState } from "react";
import { formatDuration } from "@/lib/format";
import { cn } from "@/lib/utils";

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/** The reply deadline, large and ticking each second, in words as well as lime. */
export function SlaCountdown({ lead }: { lead: InboxLead }) {
  const [now, setNow] = useState(() => Date.now());
  const waiting = !lead.firstReplyAt && lead.sla.dueAt !== null && (lead.status === "NEW" || lead.status === "ASSIGNED");
  useEffect(() => {
    if (!waiting) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [waiting, lead.sla.dueAt]);

  let Icon = Timer;
  let title: string;
  let note: string;
  let late = false;
  if (waiting) {
    const left = Math.round((Date.parse(lead.sla.dueAt as string) - now) / 1000);
    late = left < 0;
    Icon = late ? AlertCircle : Timer;
    title = late ? `${formatDuration(-left / 60)} past the reply time` : left < 3600 ? `Reply within ${clock(left)}` : `Reply within ${formatDuration(left / 60)}`;
    note = late ? "Call or message them now. If nobody does, the inquiry is passed to someone else." : "Time left to make first contact before it is passed on.";
  } else if (lead.firstReplyAt) {
    Icon = CircleCheck;
    const minutes = Math.max(0, Math.round((Date.parse(lead.firstReplyAt) - Date.parse(lead.createdAt)) / 60_000));
    title = `First contact made in ${formatDuration(minutes)}`;
    note = "The reply clock has stopped.";
  } else {
    Icon = UserRound;
    title = lead.status === "NEW" ? "Not assigned yet" : "No reply clock";
    note = lead.status === "NEW" ? "The clock starts once someone is looking after it." : "This inquiry is closed.";
  }
  return (
    <div className={cn("flex items-start gap-3 rounded-2xl p-4", late ? "bg-primary text-primary-foreground" : "surface-tile")}>
      <Icon aria-hidden className="mt-0.5 size-5 shrink-0" />
      <div className="grid min-w-0 gap-0.5">
        <p role="timer" aria-live="off" className="text-lg leading-tight nums">
          {title}
        </p>
        <p className={cn("text-xs text-pretty", !late && "text-muted-foreground")}>{note}</p>
      </div>
    </div>
  );
}
