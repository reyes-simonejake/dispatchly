import { Check, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/** An icon that morphs into a check while `done` is true (scale + fade, instant with reduced motion). */
export function MorphIcon({ icon: Icon, done, className }: { icon: LucideIcon; done: boolean; className?: string }) {
  return (
    <span aria-hidden className={cn("relative grid size-4 place-items-center [&_svg]:absolute [&_svg]:size-4 [&_svg]:transition-[opacity,scale] [&_svg]:duration-(--duration-base) motion-reduce:[&_svg]:transition-none", className)}>
      <Icon className={cn(done ? "scale-50 opacity-0" : "opacity-100")} />
      <Check className={cn(done ? "opacity-100" : "scale-50 opacity-0")} />
    </span>
  );
}
