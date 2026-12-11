import { Hourglass } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { EmptyState } from "@/components/states/states";
import { Button } from "@/components/ui/button";
import { ROLE_LABEL } from "@/lib/nav";
import { useSession } from "@/lib/session";

/** Where a role with no screens yet lands (a partner team, with the live account). It never links to itself. */
export default function WelcomeRoute() {
  const { persona, signOut } = useSession();
  return (
    <>
      <PageHeader title={`Hello, ${persona.name}`} />
      <EmptyState
        icon={Hourglass}
        title="There’s nothing here for your role yet"
        description={`You’re signed in as ${ROLE_LABEL[persona.role].toLowerCase()}. Screens for your team aren’t ready yet. The business owner can tell you when they are.`}
        action={
          signOut ? (
            <Button variant="secondary" className="h-10 rounded-full px-4" onClick={signOut}>
              Sign out
            </Button>
          ) : undefined
        }
      />
    </>
  );
}
