import { useQuery } from "@tanstack/react-query";
import { Lock } from "lucide-react";
import { useState } from "react";
import { queries } from "@/api/queries";
import { DetailSection } from "@/components/detail-sheet";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatMoney } from "@/lib/format";
import { useSession } from "@/lib/session";
import { PayoutDialog, type PayoutTarget } from "./payout-dialog";

/** On a job with a partner team: what was agreed with them, and whether it can still change. Managers only. */
export function JobPayouts({ jobId, jobReference }: { jobId: string; jobReference: string }) {
  const { persona } = useSession();
  const query = useQuery(queries.jobPayouts(persona.id, jobId));
  const [target, setTarget] = useState<PayoutTarget | null>(null);
  return (
    <DetailSection title="Partner team pay">
      {query.isPending ? (
        <div role="status">
          <span className="sr-only">Loading the agreed amounts…</span>
          <Skeleton className="h-11 rounded-xl" />
        </div>
      ) : query.isError ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span>We couldn’t load the agreed amount. {query.error.message}</span>
          <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
            Try again
          </Button>
        </div>
      ) : (
        <ul className="grid gap-3">
          {query.data.map((p) => (
            <li key={p.userId} className="flex flex-wrap items-center justify-between gap-3 text-sm">
              <span className="grid min-w-0 gap-0.5">
                <span className="truncate font-medium">{p.userName}</span>
                <span className="text-muted-foreground nums">
                  {p.payoutMinor !== null ? `${formatMoney(p.payoutMinor)} agreed` : p.locked ? "Standard rate per job" : "No agreed amount"}
                </span>
                {p.payoutMinor === null && !p.locked ? <span className="text-xs text-muted-foreground text-pretty">Their standard rate is used. If they have none, their pay stays blocked until you set an amount.</span> : null}
              </span>
              {p.locked ? (
                <span className="flex max-w-56 items-start gap-1.5 text-xs text-muted-foreground">
                  <Lock aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                  On approved pay, so it can’t change. Adjust their next statement instead.
                </span>
              ) : (
                <Button variant="outline" size="sm" aria-label={`Change amount for ${p.userName}`} onClick={() => setTarget({ jobId, jobReference, userId: p.userId, userName: p.userName, payoutMinor: p.payoutMinor })}>
                  Change amount
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <PayoutDialog target={target} onClose={() => setTarget(null)} />
    </DetailSection>
  );
}
