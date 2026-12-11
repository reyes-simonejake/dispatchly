import { Info } from "lucide-react";
import type { ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/**
 * The ⓘ next to a metric: what it measures, over what period, and whether up is good.
 * A real button so keyboard and touch users can open it too.
 */
export function InfoTip({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={`About ${label}`}
          className={cn(
            "relative grid size-6 shrink-0 place-items-center rounded-full pointer-coarse:after:absolute pointer-coarse:after:-inset-2.5 text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 [&_svg]:block [&_svg]:size-3.5",
            className,
          )}
        >
          <Info aria-hidden />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-72 text-xs leading-relaxed">
        {children}
      </TooltipContent>
    </Tooltip>
  );
}
