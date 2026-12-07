import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, use, useCallback, useEffect, useMemo, useState } from "react";
import { getRequestContext, setRequestContext } from "@/api/client";
import { queries } from "@/api/queries";
import type { QueryScope } from "@/api/queries";
import type { MockScenario, Persona } from "@/api/types";

const CITY_SCOPE_KEY = "dispatchly.city-scope";

interface Session {
  persona: Persona;
  personas: Persona[];
  setPersonaId: (id: string) => void;
  scenario: MockScenario;
  setScenario: (scenario: MockScenario) => void;
  /** The city an admin is looking at (null = all). Managers are always their own city. */
  cityScope: string | null;
  setCityScope: (cityId: string | null) => void;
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
  const [adminScope, setAdminScope] = useState<string | null>(() => localStorage.getItem(CITY_SCOPE_KEY));

  const setCityScope = useCallback((cityId: string | null) => {
    if (cityId) localStorage.setItem(CITY_SCOPE_KEY, cityId);
    else localStorage.removeItem(CITY_SCOPE_KEY);
    setAdminScope(cityId);
  }, []);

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

  const cityScope = persona ? (persona.cityId ?? adminScope) : null;
  const value = useMemo<Session | null>(
    () => (persona && personas ? { persona, personas, setPersonaId, scenario, setScenario, cityScope, setCityScope } : null),
    [persona, personas, setPersonaId, scenario, setScenario, cityScope, setCityScope],
  );

  if (!value) return fallback(personasQuery.isError ? "error" : "loading", () => void personasQuery.refetch());
  return <SessionContext value={value}>{children}</SessionContext>;
}

export function useSession(): Session {
  const session = use(SessionContext);
  if (!session) throw new Error("useSession must be used inside SessionProvider");
  return session;
}

/** The persona and city every data query is keyed and filtered by. */
export function useScope(): QueryScope {
  const { persona, cityScope } = useSession();
  return { personaId: persona.id, cityId: cityScope };
}
