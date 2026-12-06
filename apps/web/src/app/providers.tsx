import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { isForbidden } from "@/api/client";
import { ErrorState, LoadingState } from "@/components/states/states";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SessionProvider } from "@/lib/session";
import { ThemeProvider } from "@/lib/theme";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      // Never retry a permission failure; retry other failures once.
      retry: (count, error) => !isForbidden(error) && count < 1,
      refetchOnWindowFocus: false,
    },
  },
});

function BootFallback({ state, retry }: { state: "loading" | "error"; retry: () => void }) {
  return (
    <div className="mx-auto flex min-h-svh max-w-md flex-col justify-center p-6">
      {state === "loading" ? <LoadingState rows={3} label="Starting Dispatchly" /> : <ErrorState error={new Error("Could not load demo roles.")} onRetry={retry} />}
    </div>
  );
}

export function Providers({ children }: { children: ReactNode }) {
  return (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={300}>
          <SessionProvider fallback={(state, retry) => <BootFallback state={state} retry={retry} />}>{children}</SessionProvider>
          <Toaster position="bottom-right" />
        </TooltipProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}
