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
import type { InvoiceStatus, PayStatus } from "@dispatchly/shared";
import { formatDuration } from "@/lib/format";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";

/**
 * Status vocabulary, three colours only. Every status has its own icon, so a column of
 * statuses can be told apart by shape as well as by the word; the tone sets emphasis:
 *   actNow  solid lime chip, ink text   (overdue, SLA breached: the few that need you now)
 *   atRisk  lime-wash chip, ink text    (late but not top of the list, unpaid, reply soon)
 *   normal  ink icon + ink text         (scheduled, new, in progress)
 *   done    muted icon + muted text     (done, paid, booked)
 *   closed  muted icon + muted text     (lost, cancelled, draft)
 * Lime is never text: the word is always ink or muted grey.
 */
export type Tone = "actNow" | "atRisk" | "normal" | "done" | "closed";

const DEFAULT_ICON: Record<Tone, LucideIcon> = {
  actNow: AlertCircle,
  atRisk: Clock,
  normal: CircleDot,
  done: CircleCheck,
  closed: CircleSlash,
};

const TONE: Record<Tone, string> = {
  actNow: "h-6 rounded-full bg-primary pr-2.5 pl-1.5 text-xs font-medium text-primary-foreground",
  atRisk: "h-6 rounded-full bg-accent-soft pr-2.5 pl-1.5 text-xs font-medium text-foreground",
  normal: "h-6 text-sm text-foreground",
  done: "h-6 text-sm text-muted-foreground",
  closed: "h-6 text-sm text-muted-foreground",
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
  IN_PROGRESS: { label: "Cleaning now", tone: "normal", icon: Timer },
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
  DRAFT: { label: "Draft (not sent)", tone: "closed", icon: FilePen },
  SENT: { label: "Sent", tone: "normal", icon: Clock },
  PART_PAID: { label: "Part paid", tone: "normal", icon: CircleDot },
  PAID: { label: "Paid", tone: "done", icon: BadgeCheck },
  VOID: { label: "Void", tone: "closed", icon: CircleSlash },
};
const OVERDUE: Spec = { label: "Overdue", tone: "normal", icon: AlertCircle };

export const JobStatusLabel = ({ status, className }: { status: JobStatus; className?: string }) => <Status {...JOB_STATUS[status]} className={className} />;
export const LeadStatusLabel = ({ status }: { status: LeadStatus }) => <Status {...LEAD_STATUS[status]} />;
/** The stored status, and beside it "Overdue" when the server says it is (sent, unpaid, past its due date). */
export const InvoiceStatusLabel = ({ status, overdue = false, compact = false }: { status: InvoiceStatus; overdue?: boolean; compact?: boolean }) => (
  <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
    {/* Compact (a phone row): an overdue invoice is just "Overdue", the status behind it is "Sent" or "Part paid" anyway. */}
    {compact && overdue ? null : <Status {...INVOICE_STATUS[status]} />}
    {/* Quiet on purpose: ink, bold, an icon. Lime stays for the one primary action on a screen. */}
    {overdue ? <Status {...OVERDUE} className="font-semibold" /> : null}
  </span>
);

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

export const PAY_STATUS: Record<PayStatus, Spec> = {
  DRAFT: { label: "Needs approval", tone: "atRisk", icon: FilePen },
  APPROVED: { label: "To be paid", tone: "normal", icon: Clock },
  PAID: { label: "Paid", tone: "done", icon: BadgeCheck },
};
export const PayStatusLabel = ({ status }: { status: PayStatus }) => <Status {...PAY_STATUS[status]} />;
