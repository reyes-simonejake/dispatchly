import { Navigate, useRouteError } from "react-router";
import { ErrorState } from "@/components/states/states";
import { isFirstVisit } from "@/lib/demo-story";
import { homePath } from "@/lib/nav";
import { useSession } from "@/lib/session";

export function HomeRedirect() {
  const { persona } = useSession();
  return <Navigate to={__USE_MOCKS__ && isFirstVisit() ? "/start" : homePath(persona.role)} replace />;
}

/** Catches render errors inside a screen, keeping the shell usable. */
export function ScreenError() {
  const error = useRouteError();
  return <ErrorState error={error} onRetry={() => window.location.reload()} />;
}

/** Last resort if the shell itself fails to render. */
export function AppError() {
  const error = useRouteError();
  return (
    <div className="mx-auto flex min-h-svh max-w-md flex-col justify-center p-6">
      <ErrorState error={error} onRetry={() => window.location.reload()} />
    </div>
  );
}

