import { initials } from "@/lib/format";
import { cn } from "@/lib/utils";

const SIZE = {
  xs: "size-6 text-[10px]",
  sm: "size-7 text-[11px]",
  md: "size-8 text-xs",
  lg: "size-10 text-sm",
  xl: "size-12 text-base",
} as const;

/** Stable tint per name: same person, same avatar, everywhere. */
function tint(name: string): 1 | 2 | 3 {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return ((hash % 3) + 1) as 1 | 2 | 3;
}

const TINT = {
  1: "bg-(--avatar-1) text-(--avatar-1-foreground)",
  2: "bg-(--avatar-2) text-(--avatar-2-foreground)",
  3: "bg-(--avatar-3) text-(--avatar-3-foreground)",
} as const;

/** Initials avatar in ink tints only (three-colour rule; no photos of real people). */
export function PersonAvatar({ name, size = "md", className }: { name: string; size?: keyof typeof SIZE; className?: string }) {
  return (
    <span
      aria-hidden
      data-initials={initials(name)}
      // The initials are drawn with CSS, so they are not text in the page: a button that holds an
      // avatar keeps a label that matches its real visible words (WCAG 2.5.3 Label in Name).
      className={cn("grid shrink-0 place-items-center rounded-full leading-none font-medium select-none after:content-[attr(data-initials)]", SIZE[size], TINT[tint(name)], className)}
    />
  );
}
