import { ChevronDown, ChevronUp } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";
import { PersonAvatar } from "@/components/common/person-avatar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

interface DetailSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  subtitle: ReactNode;
  /** Initials avatar for people; omit for documents (invoices). */
  avatarName?: string;
  status?: ReactNode;
  /** Round quick actions (call, email) under the header. */
  quickActions?: ReactNode;
  footer?: ReactNode;
  /** Previous/next controls above the title (see RecordNav). */
  nav?: ReactNode;
  children: ReactNode;
}

/** List → detail: the row's record in a right-hand sheet, URL-addressable via ?open=. */
export function DetailSheet({ open, onOpenChange, title, subtitle, avatarName, status, quickActions, footer, nav, children }: DetailSheetProps) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="gap-0">
        <SheetHeader className="gap-4 pb-4">
          {nav}
          <div className="flex items-center gap-4">
            {avatarName ? <PersonAvatar name={avatarName} size="xl" /> : null}
            <div className="grid min-w-0 gap-1">
              <SheetTitle className="line-clamp-2 break-words" title={typeof title === "string" ? title : undefined}>
                {title}
              </SheetTitle>
              <SheetDescription className="line-clamp-2 break-words" title={typeof subtitle === "string" ? subtitle : undefined}>
                {subtitle}
              </SheetDescription>
            </div>
          </div>
          {status || quickActions ? (
            <div className="flex items-center justify-between gap-3">
              <div>{status}</div>
              <div className="flex items-center gap-2">{quickActions}</div>
            </div>
          ) : null}
        </SheetHeader>
        <div className="flex flex-1 flex-col gap-3 overflow-y-auto px-6 pb-6">{children}</div>
        {footer ? <SheetFooter>{footer}</SheetFooter> : null}
      </SheetContent>
    </Sheet>
  );
}

/** A muted tile inside the sheet with a small heading. */
export function DetailSection({ title, children, className, action }: { title: string; children: ReactNode; className?: string; action?: ReactNode }) {
  return (
    <section className={cn("surface-tile flex flex-col gap-3 p-4", className)}>
      <div className="flex min-h-7 items-center justify-between gap-3">
        <h3 className="text-sm font-medium">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Label/value rows. Values right-aligned so numbers line up. */
export function DetailList({ items }: { items: Array<{ label: string; value: ReactNode }> }) {
  return (
    <dl className="grid gap-2.5 text-sm">
      {items.map((item) => (
        <div key={item.label} className="flex items-baseline justify-between gap-4">
          <dt className="shrink-0 text-muted-foreground">{item.label}</dt>
          <dd title={typeof item.value === "string" ? item.value : undefined} className="line-clamp-3 min-w-0 text-right break-words [overflow-wrap:anywhere] nums">
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Round icon link for quick actions (call, email, directions). White glass at rest, fills
 * with ink on hover while the icon reacts (the phone rings, the envelope hops), pulses when
 * pressed, and, for call and email, says what it is doing with a Copy shortcut in case the
 * computer has no phone or mail app set up.
 */
export function QuickAction({ href, label, children }: { href: string; label: string; children: ReactNode }) {
  const kind = href.startsWith("tel:") ? "phone" : href.startsWith("mailto:") ? "mail" : "link";
  const [pulse, setPulse] = useState(0);
  const onClick = () => {
    setPulse((n) => n + 1);
    if (kind === "link") return;
    const value = decodeURIComponent(href.replace(/^(tel|mailto):/, ""));
    const name = label.replace(/^(Call|Email) /, "");
    toast(kind === "phone" ? `Calling ${name}…` : `Opening an email to ${name}…`, {
      description: value,
      action: {
        label: "Copy",
        onClick: () => void navigator.clipboard?.writeText(value).then(() => toast.success(`Copied ${value}`)),
      },
    });
  };
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <a
          href={href}
          aria-label={label}
          onClick={onClick}
          className="group/qa relative grid size-10 place-items-center pointer-coarse:size-11 rounded-full bg-card text-foreground shadow-xs ring-1 ring-border transition-[background-color,color,translate,scale,box-shadow] duration-(--duration-base) ease-(--ease-out-soft) outline-none hover:-translate-y-0.5 hover:bg-ink hover:text-ink-foreground hover:shadow-pop focus-visible:ring-3 focus-visible:ring-ring/50 active:translate-y-0 active:scale-90 motion-reduce:transition-colors motion-reduce:hover:translate-y-0 motion-reduce:active:scale-100 [&_svg]:block [&_svg]:size-4"
        >
          <span
            aria-hidden
            className={cn(
              "grid place-items-center",
              kind === "phone" && "group-hover/qa:animate-[qa-ring_650ms_ease-in-out] motion-reduce:animate-none",
              kind === "mail" && "group-hover/qa:animate-[qa-nudge_380ms_var(--ease-out-soft)] motion-reduce:animate-none",
            )}
          >
            {children}
          </span>
          {pulse > 0 ? <span key={pulse} aria-hidden className="pointer-events-none absolute inset-0 animate-[qa-pulse_550ms_ease-out_forwards] rounded-full text-ink motion-reduce:hidden" /> : null}
        </a>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * "3 of 18" with previous/next, for stepping through the list without closing the
 * pane. j/k do the same while no field has focus.
 */
export function RecordNav({ index, count, noun, onStep }: { index: number; count: number; noun: string; onStep: (delta: -1 | 1) => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || t?.closest("input, textarea, select, [contenteditable=true], [role=menu], [role=listbox]")) return;
      if (e.key === "j" && index < count - 1) onStep(1);
      else if (e.key === "k" && index > 0) onStep(-1);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [index, count, onStep]);
  if (index < 0 || count < 2) return null;
  const btn = "grid size-8 place-items-center pointer-coarse:size-11 rounded-full border border-border bg-card outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-40 [&_svg]:size-4";
  return (
    <div className="flex items-center gap-2 pr-10 text-xs text-muted-foreground">
      <button type="button" className={btn} aria-label={`Previous ${noun}`} aria-keyshortcuts="k" disabled={index === 0} onClick={() => onStep(-1)}>
        <ChevronUp aria-hidden />
      </button>
      <button type="button" className={btn} aria-label={`Next ${noun}`} aria-keyshortcuts="j" disabled={index >= count - 1} onClick={() => onStep(1)}>
        <ChevronDown aria-hidden />
      </button>
      <span className="nums" aria-live="polite">
        {index + 1} of {count}
      </span>
    </div>
  );
}
