import { useSyncExternalStore } from "react";
import { BOOKING_PATH } from "./attribution";

/** Demo build only: the order a visitor is walked through, one real screen at a time. */
export interface StoryStep {
  /** The person the app acts as; null is the customer, who has no account. */
  personaId: string | null;
  who: string;
  path: string;
  title: string;
  body: string;
}

const OWNER = { personaId: "usr-morgan", who: "Owner" };
const MANAGER = { personaId: "usr-dana", who: "City manager" };
const CLEANER = { personaId: "usr-rosa", who: "Cleaner" };

export const STORY: readonly StoryStep[] = [
  { personaId: null, who: "Customer", path: BOOKING_PATH, title: "A customer asks for a cleaning", body: "You clicked a Google ad. Choose Santa Aurelia, fill in any name and number, and send it." },
  { ...MANAGER, path: "/leads", title: "It reaches the right person", body: "New requests land at the top, already given to someone, with the reason. Open one and skip the reply time to see it passed on." },
  { ...MANAGER, path: "/quotes", title: "Send a price", body: "Open a quote to see what the customer sees. They accept it online, without an account." },
  { ...MANAGER, path: "/calendar", title: "Plan the day", body: "Drag a booking onto someone’s row. If they’re already busy, you’re told before anything is saved." },
  { ...CLEANER, path: "/today", title: "Do the job", body: "This is the cleaner’s phone view: the next address, the checklist and photos. No prices, and only their own jobs." },
  { ...MANAGER, path: "/invoices", title: "Get paid", body: "Open an unpaid bill, then send a payment link or record cash. No real money moves." },
  { ...OWNER, path: "/pay", title: "Pay the team", body: "Commission is worked out from paid jobs. Every amount leads back to the job it came from." },
  { ...OWNER, path: "/dashboard/ads", title: "See which ads pay for themselves", body: "What each ad cost, what it earned, and what came back for every peso." },
  { personaId: "usr-theo", who: "City manager, Port Marisol", path: "/leads", title: "Each city sees only its own", body: "You’re now the manager of another city. Nothing from Santa Aurelia is here." },
];

const STEP_KEY = "dispatchly.demo-step";
const PERSONA_KEY = "dispatchly.persona";
const listeners = new Set<() => void>();

function read(): number | null {
  if (!__USE_MOCKS__) return null;
  try {
    const raw = localStorage.getItem(STEP_KEY);
    const n = raw === null ? Number.NaN : Number(raw);
    return Number.isInteger(n) && n >= 0 && n < STORY.length ? n : null;
  } catch {
    return null;
  }
}

export function setStoryStep(step: number | null): void {
  try {
    if (step === null) localStorage.removeItem(STEP_KEY);
    else localStorage.setItem(STEP_KEY, String(step));
  } catch {
    // Storage blocked: the guide just doesn't show.
  }
  for (const l of listeners) l();
}

/** Where the visitor is in the story, or null when they aren't following it. */
export const useStoryStep = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    read,
  );

/** True until someone picks who to be, so the demo's first page can offer the choice. */
export function isFirstVisit(): boolean {
  try {
    return localStorage.getItem(PERSONA_KEY) === null;
  } catch {
    return false;
  }
}
