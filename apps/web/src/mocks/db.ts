import { createSeed, type MockDb } from "./fixtures";

const STORAGE_KEY = "dispatchly.mock-db.v4-php";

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

/**
 * The mock database, persisted to localStorage. It reseeds when the stored copy
 * was seeded on an earlier day, so "today" views always have data in the demo.
 */
export function getDb(): MockDb {
  if (cache && cache.seededOn === today()) return cache;
  const stored = read();
  cache = stored && stored.seededOn === today() ? stored : createSeed();
  save();
  return cache;
}

export function save(): void {
  if (cache) localStorage.setItem(STORAGE_KEY, JSON.stringify(cache));
}

export function resetDb(): void {
  cache = createSeed();
  save();
}
