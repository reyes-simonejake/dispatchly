import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, use, useCallback, useEffect, useMemo, useState } from "react";
import { getRequestContext, setRequestContext } from "@/api/client";
import { queries } from "@/api/queries";
import type { MockScenario, Persona } from "@/api/types";

interface Session {
  persona: Persona;
  personas: Persona[];
  setPersonaId: (id: string) => void;
  scenario: MockScenario;
  setScenario: (scenario: MockScenario) => void;
}

const SessionContext = createContext<Session | null>(null);

interface SessionProviderProps {
  children: ReactNode;
  /** Rendered while the persona list loads, or if it fails. */
  fallback: (state: "loading" | "error", retry: () => void) => ReactNode;
}

/**
 * Demo session: which persona the app acts as, and which mock scenario is active.
 * Real auth replaces the persona half of this in a later phase.
 */
export function SessionProvider({ children, fallback }: SessionProviderProps) {
  const queryClient = useQueryClient();
  const personasQuery = useQuery(queries.personas());
  const [personaId, setPersonaIdState] = useState(() => getRequestContext().personaId);
  const [scenario, setScenarioState] = useState(() => getRequestContext().scenario);

  const setPersonaId = useCallback((id: string) => {
    setRequestContext({ personaId: id });
    setPersonaIdState(id);
  }, []);

  const setScenario = useCallback(
    (next: MockScenario) => {
      setRequestContext({ scenario: next });
      setScenarioState(next);
      // Scenario is not part of query keys, so drop cached data and refetch.
      void queryClient.resetQueries({ predicate: (q) => q.queryKey[0] !== "demo" });
    },
    [queryClient],
  );

  const personas = personasQuery.data;
  const persona = personas?.find((p) => p.id === personaId);
  const firstPersonaId = personas?.[0]?.id;

  // A stored persona id that no longer exists (e.g. after a fixture change) falls
  // back to the first persona, so the request headers stay valid. This is a
  // one-off correction of external (localStorage) state, so an effect is right.
  useEffect(() => {
    if (personas && !persona && firstPersonaId) setPersonaId(firstPersonaId);
  }, [personas, persona, firstPersonaId, setPersonaId]);

  const value = useMemo<Session | null>(
    () => (persona && personas ? { persona, personas, setPersonaId, scenario, setScenario } : null),
    [persona, personas, setPersonaId, scenario, setScenario],
  );

  if (!value) return fallback(personasQuery.isError ? "error" : "loading", () => void personasQuery.refetch());
  return <SessionContext value={value}>{children}</SessionContext>;
}

export function useSession(): Session {
  const session = use(SessionContext);
  if (!session) throw new Error("useSession must be used inside SessionProvider");
  return session;
}
