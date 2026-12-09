import type { JobStatus, LeadStatus } from "@dispatchly/shared";
import {
  AlertCircle,
  BadgeCheck,
  CalendarCheck,
  CalendarClock,
  CircleCheck,
  CircleDot,
  CircleSlash,
  Clock,
  FilePen,
  FileText,
  Inbox,
  type LucideIcon,
  PhoneCall,
  Timer,
  UserCheck,
} from "lucide-react";
import type { InvoiceStatus } from "@/api/types";
import { formatDuration } from "@/lib/format";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";

/**
 * Status vocabulary. Every status has its own icon and a word, so colour is never the
 * only signal; the tone sets the colour and emphasis (tokens: --status-*):
 *   actNow    late / breached: coral-red chip      (overdue, SLA breached)
 *   atRisk    at risk / pending: amber chip        (unpaid, reply soon, nobody on it)
 *   progress  in progress: primary-tint chip       (cleaning now, working)
 *   normal    ink text, primary icon               (booked, new, replied)
 *   done      done / paid: leaf-green chip         (finished, paid, booked lead)
 *   closed    neutral grey text and icon           (lost, cancelled, not sent)
 * Chips are small tinted pills, never large fills.
 */
export type Tone = "actNow" | "atRisk" | "progress" | "normal" | "done" | "closed";

const DEFAULT_ICON: Record<Tone, LucideIcon> = {
  actNow: AlertCircle,
  atRisk: Clock,
  progress: Timer,
  normal: CircleDot,
  done: CircleCheck,
  closed: CircleSlash,
};

const CHIP = "h-6 rounded-full pr-2.5 pl-1.5 text-xs font-medium ring-1 ring-current/15 ring-inset";
const TONE: Record<Tone, string> = {
  actNow: `${CHIP} bg-status-late-soft text-status-late`,
  atRisk: `${CHIP} bg-status-risk-soft text-status-risk`,
  progress: `${CHIP} bg-status-progress-soft text-status-progress`,
  normal: "h-6 text-sm text-foreground [&_svg]:text-accent-strong",
  done: `${CHIP} bg-status-done-soft text-status-done`,
  closed: "h-6 text-sm text-status-neutral",
};

export function Status({ tone, label, icon, className }: { tone: Tone; label: string; icon?: LucideIcon; className?: string }) {
  const Icon = icon ?? DEFAULT_ICON[tone];
  return (
    <span className={cn("inline-flex items-center gap-1.5 leading-none whitespace-nowrap nums [&_svg]:block [&_svg]:size-3.5 [&_svg]:shrink-0", TONE[tone], className)}>
      <Icon aria-hidden />
      {label}
    </span>
  );
}

type Spec = { label: string; tone: Tone; icon: LucideIcon };

export const JOB_STATUS: Record<JobStatus, Spec> = {
  SCHEDULED: { label: "Booked", tone: "normal", icon: CalendarClock },
  IN_PROGRESS: { label: "Cleaning now", tone: "progress", icon: Timer },
  DONE: { label: "Finished", tone: "done", icon: CircleCheck },
  PAID: { label: "Paid", tone: "done", icon: BadgeCheck },
  CANCELLED: { label: "Cancelled", tone: "closed", icon: CircleSlash },
};

export const LEAD_STATUS: Record<LeadStatus, Spec> = {
  NEW: { label: "New", tone: "normal", icon: Inbox },
  ASSIGNED: { label: "Assigned", tone: "normal", icon: UserCheck },
  CONTACTED: { label: "Replied", tone: "normal", icon: PhoneCall },
  QUOTED: { label: "Price sent", tone: "normal", icon: FileText },
  BOOKED: { label: "Booked", tone: "done", icon: CalendarCheck },
  LOST: { label: "Didn’t book", tone: "closed", icon: CircleSlash },
};

export const INVOICE_STATUS: Record<InvoiceStatus, Spec> = {
  DRAFT: { label: "Not sent", tone: "closed", icon: FilePen },
  SENT: { label: "Unpaid", tone: "atRisk", icon: Clock },
  PAID: { label: "Paid", tone: "done", icon: BadgeCheck },
  OVERDUE: { label: "Late", tone: "actNow", icon: AlertCircle },
};

export const JobStatusLabel = ({ status, className }: { status: JobStatus; className?: string }) => <Status {...JOB_STATUS[status]} className={className} />;
export const LeadStatusLabel = ({ status }: { status: LeadStatus }) => <Status {...LEAD_STATUS[status]} />;
export const InvoiceStatusLabel = ({ status }: { status: InvoiceStatus }) => <Status {...INVOICE_STATUS[status]} />;

/** Minutes until (negative: since) a first-reply deadline. */
export function useSlaMinutes(dueAt: string): number {
  const now = useNow();
  return Math.round((Date.parse(dueAt) - now) / 60_000);
}

/**
 * First-reply countdown, in plain words: "42 m to reply", "3 h 1 m late".
 * Only the most urgent few get the solid act-now chip (`urgent`); other late leads
 * use the quieter at-risk treatment, so the list is not a sea of accent.
 */
export function SlaStatus({ dueAt, urgent = true }: { dueAt: string; urgent?: boolean }) {
  const minutes = useSlaMinutes(dueAt);
  if (minutes < 0) return <Status tone={urgent ? "actNow" : "atRisk"} label={`Waiting ${formatDuration(-minutes)}`} />;
  if (minutes <= 5) return <Status tone="atRisk" icon={Timer} label={`Reply in ${formatDuration(minutes)}`} />;
  return <Status tone="normal" icon={Timer} label={`Reply in ${formatDuration(minutes)}`} />;
}
