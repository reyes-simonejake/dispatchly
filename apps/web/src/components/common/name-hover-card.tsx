import type { ReactNode } from "react";
import { PersonAvatar } from "@/components/common/person-avatar";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";

/**
 * Hover (or keyboard focus) on a name shows who they are without opening anything.
 * Pointer-only extra: the same facts are in the detail pane for touch and screen readers.
 */
export function NameHoverCard({ name, subtitle, facts, children }: { name: string; subtitle?: string; facts: Array<{ label: string; value: ReactNode }>; children: ReactNode }) {
  return (
    <HoverCard openDelay={350} closeDelay={120}>
      <HoverCardTrigger asChild>{children}</HoverCardTrigger>
      <HoverCardContent align="start" side="bottom" className="w-72 p-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-3">
          <PersonAvatar name={name} size="lg" />
          <div className="grid min-w-0">
            <span className="truncate font-medium">{name}</span>
            {subtitle ? <span className="truncate text-xs text-muted-foreground">{subtitle}</span> : null}
          </div>
        </div>
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
          {facts.map((f) => (
            <div key={f.label} className="contents">
              <dt className="text-muted-foreground">{f.label}</dt>
              <dd className="min-w-0 truncate nums">{f.value}</dd>
            </div>
          ))}
        </dl>
      </HoverCardContent>
    </HoverCard>
  );
}
