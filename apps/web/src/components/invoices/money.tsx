import { AnimatedNumber } from "@/components/common/animated-number";
import { formatMoneyWhole } from "@/lib/format";
import { cn } from "@/lib/utils";

/** "₱31,211" with the symbol small and muted, the reference's money style. Counts to new values. */
export function Money({ minor, className }: { minor: number; className?: string }) {
  return (
    <AnimatedNumber
      value={minor}
      className={cn("nums", className)}
      label={formatMoneyWhole(minor)}
      format={(n) => {
        // Whole pesos in the summary: centavos add width, not meaning, at this size.
        const text = formatMoneyWhole(Math.round(n));
        return (
          <>
            <span className="mr-0.5 align-[0.35em] text-[0.5em] text-muted-foreground">{text.slice(0, 1)}</span>
            {text.slice(1)}
          </>
        );
      }}
    />
  );
}
