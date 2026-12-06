import { formatRelative } from "@/lib/format";
import { useNow } from "@/lib/use-now";

/** "8 minutes ago", kept fresh by the shared clock; the exact time is in datetime. */
export function RelativeTime({ iso, className }: { iso: string; className?: string }) {
  const now = useNow();
  return (
    <time dateTime={iso} className={className}>
      {formatRelative(iso, now)}
    </time>
  );
}
