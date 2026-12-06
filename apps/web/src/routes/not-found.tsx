import { MapPinOff } from "lucide-react";
import { Link } from "react-router";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/states/states";
import { Button } from "@/components/ui/button";
import { homePath } from "@/lib/nav";
import { useSession } from "@/lib/session";

export default function NotFoundRoute() {
  const { persona } = useSession();
  return (
    <>
      <PageHeader title="Page not found" />
      <EmptyState
        icon={MapPinOff}
        title="There’s nothing at this address"
        description="The link may be old, or the page may have moved."
        action={
          <Button asChild variant="secondary" className="h-10 rounded-full px-4">
            <Link to={homePath(persona.role)}>Go to your home screen</Link>
          </Button>
        }
      />
    </>
  );
}
