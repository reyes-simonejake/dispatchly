import { createEmptySeed, createHostileSeed, createSeed, type MockDb } from "./fixtures";

const STORAGE_KEY = "dispatchly.mock-db.v7-open-items";

/**
 * Dev switch for checking screens against odd data (mock mode only; this file is never in a non-mock build):
 *   ?data=empty    a business with no activity yet
 *   ?data=hostile  very long names, emails, addresses and amounts, plus missing values
 *   ?data=normal   back to the demo data
 * The choice sticks in localStorage until changed.
 */
const MODE_KEY = "dispatchly.mock-data-mode";
type Mode = "normal" | "empty" | "hostile";

function currentMode(): Mode {
  try {
    const asked = new URLSearchParams(window.location.search).get("data");
    if (asked === "empty" || asked === "hostile" || asked === "normal") {
      localStorage.setItem(MODE_KEY, asked);
      return asked;
    }
    const stored = localStorage.getItem(MODE_KEY);
    return stored === "empty" || stored === "hostile" ? stored : "normal";
  } catch {
    return "normal";
  }
}

function seed(mode: Mode): MockDb {
  const db = mode === "empty" ? createEmptySeed() : mode === "hostile" ? createHostileSeed() : createSeed();
  db.mode = mode;
  return db;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function read(): MockDb | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    // Mock-only data we wrote ourselves; a bad copy reseeds via the catch below.
    return raw ? (JSON.parse(raw) as MockDb) : null;
  } catch {
    return null;
  }
}

let cache: MockDb | null = null;

// Another tab (the booking form, say) wrote the mock database: read it again next time.
globalThis.window?.addEventListener("storage", (e) => {
  if (e.key === STORAGE_KEY) cache = null;
});

/**
 * The mock database, persisted to localStorage. It reseeds when the stored copy
 * was seeded on an earlier day, so "today" views always have data in the demo.
 */
export function getDb(): MockDb {
  if (cache && cache.seededOn === today()) return cache;
  const stored = read();
  const mode = currentMode();
  cache = stored && stored.seededOn === today() && (stored.mode ?? "normal") === mode ? stored : seed(mode);
  save();
  return cache;
}

export function save(): void {
  if (cache) localStorage.setItem(STORAGE_KEY, JSON.stringify(cache));
}

export function resetDb(): void {
  cache = seed(currentMode());
  save();
}
