import type { Quote } from "@dispatchly/shared";
import { CircleCheck, CircleSlash, FilePen, Send, TimerOff } from "lucide-react";
import { Status, type Tone } from "@/components/status";
import { type QuoteChip, quoteChip } from "@/lib/quote-rules";
import { useNow } from "@/lib/use-now";

/** Words are the customer-facing names of each state; an accepted quote is the one that needs you (book it), so it takes the wash. */
export const QUOTE_CHIP: Record<QuoteChip, { label: string; tone: Tone; icon: typeof Send }> = {
  draft: { label: "Draft", tone: "closed", icon: FilePen },
  sent: { label: "Sent", tone: "normal", icon: Send },
  accepted: { label: "Accepted", tone: "atRisk", icon: CircleCheck },
  declined: { label: "Declined", tone: "closed", icon: CircleSlash },
  expired: { label: "Expired", tone: "closed", icon: TimerOff },
};

export function QuoteStatusChip({ quote }: { quote: Pick<Quote, "status" | "validUntil"> }) {
  const now = useNow();
  return <Status {...QUOTE_CHIP[quoteChip(quote, now)]} />;
}
