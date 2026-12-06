import type { JobStatus, LeadStatus } from "@dispatchly/shared";
import { AlertCircle, CheckCircle2, Circle, CircleDashed, CircleDot, Clock, type LucideIcon, Timer, XCircle } from "lucide-react";
import type { InvoiceStatus } from "@/api/types";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";

/**
 * Three-colour status system (DESIGN-DIRECTION.md, "Colour rule"). Every pill has an
 * icon and a word, so colour is never the only signal.
 *   act-now:  solid accent       (overdue, SLA breached, failed)
 *   at-risk:  accent outline     (SLA under 15 min, unpaid, waiting)
 *   normal:   ink outline        (scheduled, in progress, new)
 *   done:     muted grey fill    (done, paid, booked) and closed (cancelled, lost)
 */
type Tone = "actNow" | "atRisk" | "normal" | "done";

const TONE: Record<Tone, string> = {
  actNow: "bg-primary text-primary-foreground",
  atRisk: "bg-accent-soft text-accent-strong ring-1 ring-inset ring-primary",
  normal: "text-foreground ring-1 ring-inset ring-foreground/70",
  done: "bg-secondary text-muted-foreground",
};

type Spec = { label: string; tone: Tone; icon: LucideIcon };

const JOB: Record<JobStatus, Spec> = {
  SCHEDULED: { label: "Scheduled", tone: "normal", icon: Circle },
  IN_PROGRESS: { label: "In progress", tone: "normal", icon: CircleDot },
  DONE: { label: "Done", tone: "done", icon: CheckCircle2 },
  PAID: { label: "Paid", tone: "done", icon: CheckCircle2 },
  CANCELLED: { label: "Cancelled", tone: "done", icon: XCircle },
};

const LEAD: Record<LeadStatus, Spec> = {
  NEW: { label: "New", tone: "normal", icon: CircleDashed },
  ASSIGNED: { label: "Assigned", tone: "normal", icon: Circle },
  CONTACTED: { label: "Contacted", tone: "normal", icon: CircleDot },
  QUOTED: { label: "Quoted", tone: "normal", icon: Clock },
  BOOKED: { label: "Booked", tone: "done", icon: CheckCircle2 },
  LOST: { label: "Lost", tone: "done", icon: XCircle },
};

const INVOICE: Record<InvoiceStatus, Spec> = {
  DRAFT: { label: "Draft", tone: "normal", icon: CircleDashed },
  SENT: { label: "Unpaid", tone: "atRisk", icon: Clock },
  PAID: { label: "Paid", tone: "done", icon: CheckCircle2 },
  OVERDUE: { label: "Overdue", tone: "actNow", icon: AlertCircle },
};

function Pill({ spec, className }: { spec: Spec; className?: string }) {
  const Icon = spec.icon;
  return (
    <span className={cn("inline-flex h-6 items-center gap-1 rounded-full px-2.5 text-xs font-medium whitespace-nowrap", TONE[spec.tone], className)}>
      <Icon className="size-3.5" aria-hidden />
      {spec.label}
    </span>
  );
}

export const JobStatusBadge = ({ status, className }: { status: JobStatus; className?: string }) => <Pill spec={JOB[status]} className={className} />;
export const LeadStatusBadge = ({ status }: { status: LeadStatus }) => <Pill spec={LEAD[status]} />;
export const InvoiceStatusBadge = ({ status }: { status: InvoiceStatus }) => <Pill spec={INVOICE[status]} />;

/** First-reply countdown: solid accent when breached, accent outline inside 15 min. */
export function SlaBadge({ dueAt }: { dueAt: string }) {
  const now = useNow();
  const minutes = Math.round((Date.parse(dueAt) - now) / 60_000);
  const spec: Spec =
    minutes < 0
      ? { label: `${Math.abs(minutes)} min overdue`, tone: "actNow", icon: AlertCircle }
      : minutes <= 15
        ? { label: `${minutes} min left`, tone: "atRisk", icon: Timer }
        : { label: `${minutes} min left`, tone: "normal", icon: Clock };
  return <Pill spec={spec} />;
}
