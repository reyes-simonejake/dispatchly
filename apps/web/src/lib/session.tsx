import type { LoginResponse, Session as ApiSession } from "@dispatchly/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { getRequestContext, onSignedOut, setRequestContext, type SignOutReason } from "@/api/client";
import { crm } from "@/api/crm";
import { queries } from "@/api/queries";
import { ROLE_LABEL } from "@/lib/nav";
import type { QueryScope } from "@/api/queries";
import type { MockScenario, Persona } from "@/api/types";

const CITY_SCOPE_KEY = "dispatchly.city-scope";
/** Stored UI choices that belong to a person (not the device) start with this, so signing out can drop them. */
export const USER_UI_PREFIX = "dispatchly.ui.";

/** Forget what the last person left behind on this device: remembered city, their stored view choices. Theme stays; it is the device's. */
export function clearUserUiState() {
  for (const store of [localStorage, sessionStorage]) {
    try {
      for (const key of Object.keys(store)) if (key === CITY_SCOPE_KEY || key.startsWith(USER_UI_PREFIX)) store.removeItem(key);
    } catch {
      // Storage blocked: nothing was kept there.
    }
  }
}

interface Session {
  persona: Persona;
  personas: Persona[];
  setPersonaId: (id: string) => void;
  scenario: MockScenario;
  setScenario: (scenario: MockScenario) => void;
  /** The city an admin is looking at (null = all). Managers are always their own city. */
  cityScope: string | null;
  setCityScope: (cityId: string | null) => void;
  /** Real sign-in only. */
  signOut?: () => void;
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
function DemoSessionProvider({ children, fallback }: SessionProviderProps) {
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

/** The signed-in user in the shape the screens already use. */
function toPersona({ user, allCities }: ApiSession): Persona {
  const onlyCity = !allCities && user.cityIds.length === 1 ? (user.cityIds[0] ?? null) : null;
  return { id: user.id, name: user.name, role: user.role, cityId: onlyCity, title: ROLE_LABEL[user.role] };
}

interface RealProviderProps {
  children: ReactNode;
  /** The sign-in screen, shown until there is a session. */
  signIn: (notice: SignOutReason | null, onSignedIn: (res: LoginResponse) => void) => ReactNode;
}

/** Real session: lives in memory with the tokens, so nothing about it survives a reload. */
function RealSessionProvider({ children, signIn }: RealProviderProps) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const lastUserId = useRef<string | null>(null);
  const [session, setSession] = useState<ApiSession | null>(null);
  const [notice, setNotice] = useState<SignOutReason | null>(null);
  const [cityScope, setCityScope] = useState<string | null>(null);

  const clear = useCallback(
    (reason: SignOutReason | null) => {
      // Nothing from the last account stays in memory.
      queryClient.clear();
      setCityScope(null);
      setNotice(reason);
      setSession(null);
      // A sign-out leaves no search or open record in the address for the next person. When the sign-in only ran out, the same person comes back to where they were.
      if (reason !== "expired") {
        lastUserId.current = null;
        clearUserUiState();
        void navigate("/", { replace: true });
      }
    },
    [queryClient, navigate],
  );
  const signedIn = useCallback(
    (res: LoginResponse) => {
      // Someone else signing in on the same screen starts clean too.
      if (lastUserId.current && lastUserId.current !== res.session.user.id) {
        queryClient.clear();
        clearUserUiState();
        void navigate("/", { replace: true });
      }
      lastUserId.current = res.session.user.id;
      setSession(res.session);
    },
    [queryClient, navigate],
  );
  useEffect(() => {
    onSignedOut(clear);
    return () => onSignedOut(null);
  }, [clear]);

  const value = useMemo<Session | null>(() => {
    if (!session) return null;
    const persona = toPersona(session);
    return {
      persona,
      personas: [],
      setPersonaId: () => {},
      scenario: "live",
      setScenario: () => {},
      cityScope: persona.cityId ?? cityScope,
      setCityScope,
      signOut: () => {
        void crm.auth.logout().catch(() => {});
        clear(null);
      },
    };
  }, [session, cityScope, clear]);

  if (!value) return signIn(notice, signedIn);
  return <SessionContext value={value}>{children}</SessionContext>;
}

export function SessionProvider({ children, fallback, signIn }: SessionProviderProps & RealProviderProps) {
  return __USE_MOCKS__ ? (
    <DemoSessionProvider fallback={fallback}>{children}</DemoSessionProvider>
  ) : (
    <RealSessionProvider signIn={signIn}>{children}</RealSessionProvider>
  );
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
