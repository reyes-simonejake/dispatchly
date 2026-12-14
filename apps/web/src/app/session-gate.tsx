import { LoginScreen } from "@/components/auth/login-screen";
import { ScheduleGuardProvider } from "@/components/schedule/schedule-guard";
import { AppShell } from "@/components/shell/app-shell";
import { ErrorState, LoadingState } from "@/components/states/states";
import { SessionProvider } from "@/lib/session";

/** Everything behind sign-in. The public booking form sits outside it. */
export function SignedInApp() {
  return (
    <SessionProvider
      fallback={(state, retry) => (
        <div className="mx-auto flex min-h-svh max-w-md flex-col justify-center p-6">
          {state === "loading" ? <LoadingState rows={3} label="Starting Dispatchly" /> : <ErrorState error={new Error("Could not load demo roles.")} onRetry={retry} />}
        </div>
      )}
      signIn={(notice, onSignedIn) => <LoginScreen notice={notice} onSignedIn={onSignedIn} />}
    >
      <ScheduleGuardProvider>
        <AppShell />
      </ScheduleGuardProvider>
    </SessionProvider>
  );
}
