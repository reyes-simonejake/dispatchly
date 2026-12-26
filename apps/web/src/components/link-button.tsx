import type { ComponentProps } from "react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";

/** A pill that navigates; used for empty-state next steps. Outline by default (quieter than the primary in both themes); pass `variant="default"` for the one primary step. */
export function LinkButton({ to, children, variant = "outline", size, "aria-label": label }: { "aria-label"?: string; to: string; children: string; variant?: ComponentProps<typeof Button>["variant"]; size?: ComponentProps<typeof Button>["size"] }) {
  return (
    <Button asChild variant={variant} size={size} className="h-10 rounded-full px-4">
      <Link to={to} aria-label={label}>{children}</Link>
    </Button>
  );
}
