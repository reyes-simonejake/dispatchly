import { Link } from "react-router";
import { Button } from "@/components/ui/button";

/** Secondary pill that navigates; used for empty-state next steps. */
export function LinkButton({ to, children }: { to: string; children: string }) {
  return (
    <Button asChild variant="secondary" className="h-10 rounded-full px-4">
      <Link to={to}>{children}</Link>
    </Button>
  );
}
