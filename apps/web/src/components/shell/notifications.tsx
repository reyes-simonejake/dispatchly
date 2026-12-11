import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Bell, Check, CheckCircle2, type LucideIcon, ReceiptText } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router";
import { api } from "@/api";
import { queries } from "@/api/queries";
import type { AppNotification, NotificationKind } from "@/api/types";
import { EmptyState } from "@/components/states/states";
import { Skeleton } from "@/components/ui/skeleton";
import { iconButtonClass } from "@/components/common/icon-button";
import { RelativeTime } from "@/components/relative-time";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { patchLists } from "@/lib/optimistic";
import { useScope, useSession } from "@/lib/session";
import { cn } from "@/lib/utils";

const KIND: Record<NotificationKind, { icon: LucideIcon; urgent: boolean }> = {
  SLA_BREACH: { icon: AlertCircle, urgent: true },
  INVOICE_OVERDUE: { icon: ReceiptText, urgent: true },
  JOB_DONE: { icon: CheckCircle2, urgent: false },
  LEAD_NEW: { icon: Bell, urgent: false },
};

function Item({ n, onOpen, onRead }: { n: AppNotification; onOpen: (n: AppNotification) => void; onRead: (n: AppNotification) => void }) {
  const { icon: Icon, urgent } = KIND[n.kind];
  return (
    <li className="group/item relative animate-in fade-in-0 slide-in-from-top-1 duration-200">
      {!n.read ? (
        <button
          type="button"
          onClick={() => onRead(n)}
          aria-label={`Mark “${n.title}” as read`}
          className="absolute top-2 right-2 z-[1] grid size-7 place-items-center rounded-full bg-card text-muted-foreground opacity-0 ring-1 ring-border outline-none transition-opacity group-hover/item:opacity-100 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-3 focus-visible:ring-ring/50 [&_svg]:size-3.5"
        >
          <Check aria-hidden />
        </button>
      ) : null}
      <button
        type="button"
        onClick={() => onOpen(n)}
        className="flex w-full items-start gap-3 rounded-xl px-2.5 py-2.5 text-left outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <span
          className={cn(
            "grid size-9 shrink-0 place-items-center rounded-full [&_svg]:block [&_svg]:size-4",
            urgent ? "bg-accent-soft text-accent-strong" : "bg-secondary text-foreground",
          )}
        >
          <Icon aria-hidden />
        </span>
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className={cn("line-clamp-2 break-words sm:line-clamp-1", !n.read && "font-medium")}>{n.title}</span>
          <span className="line-clamp-2 text-xs text-muted-foreground">{n.body}</span>
          <RelativeTime iso={n.at} className="text-xs text-muted-foreground" />
        </span>
        {!n.read ? <span className="dot-accent mt-1.5 size-2 shrink-0 rounded-full transition-opacity group-hover/item:opacity-0" role="img" aria-label="New" /> : null}
      </button>
    </li>
  );
}

/** Bell with an unread count; the popover lists what changed and links to it. */
export function Notifications() {
  const { persona } = useSession();
  const scope = useScope();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  // No notifications endpoint yet, so the bell is demo-only.
  const enabled = __USE_MOCKS__ && (persona.role === "ADMIN" || persona.role === "CITY_MANAGER");
  const query = useQuery({ ...queries.notifications(scope), enabled });
  const unread = query.data?.filter((n) => !n.read).length ?? 0;

  // Optimistic: the dot and the count go at once; they come back if the server says no.
  const markRead = useMutation({
    mutationFn: (ids?: string[]) => api.notifications.markRead(ids),
    onMutate: async (ids) => ({
      rollback: await patchLists<AppNotification>(queryClient, [persona.id, "notifications"], (rows) => rows.map((n) => (!ids || ids.includes(n.id) ? { ...n, read: true } : n))),
    }),
    onError: (_e, _v, ctx) => ctx?.rollback(),
    onSettled: () => queryClient.invalidateQueries({ queryKey: [persona.id, "notifications"] }),
  });

  if (!enabled) return null;

  function onOpen(n: AppNotification) {
    if (!n.read) markRead.mutate([n.id]);
    setOpen(false);
    navigate(n.href);
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={unread > 0 ? `Updates, ${unread} new` : "Updates"}
        className={iconButtonClass("lg", "glass text-foreground hover:bg-(--glass-bg-strong)")}
      >
        <Bell aria-hidden />
        {unread > 0 ? (
          <span
            aria-hidden
            data-count={unread > 9 ? "9+" : unread}
            className="absolute -top-0.5 -right-0.5 grid h-5 min-w-5 place-items-center rounded-full bg-primary px-1 text-[11px] leading-none font-medium text-primary-foreground ring-2 ring-background nums after:content-[attr(data-count)]"
          />
        ) : null}
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={8} className="w-96 p-2">
        <div className="flex items-center justify-between px-2.5 pt-1.5 pb-1">
          <h2 className="text-base font-medium">Updates</h2>
          <button
            type="button"
            disabled={unread === 0 || markRead.isPending}
            onClick={() => markRead.mutate(undefined)}
            className="rounded-md px-1.5 py-1 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
          >
            Mark all as read
          </button>
        </div>
        {query.isPending ? (
          <div role="status" className="grid gap-2 px-1 py-2">
            <span className="sr-only">Loading your updates</span>
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-14 rounded-xl" style={{ opacity: 1 - i * 0.25 }} />
            ))}
          </div>
        ) : query.isError ? (
          <EmptyState size="compact" icon={AlertCircle} title="We couldn’t load your updates" description="Check your internet connection. We will try again in a minute." />
        ) : query.data.length === 0 ? (
          <EmptyState size="compact" icon={Bell} title="You’re up to date" description="Overdue replies, overdue invoices and finished jobs show up here." />
        ) : (
          <ul className="flex max-h-[26rem] flex-col overflow-y-auto">
            {query.data.map((n) => (
              <Item key={n.id} n={n} onOpen={onOpen} onRead={(x) => markRead.mutate([x.id])} />
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
