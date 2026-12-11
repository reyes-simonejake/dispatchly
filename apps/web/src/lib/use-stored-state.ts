import { useCallback, useState } from "react";

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    // Our own UI preference; a bad value falls back below.
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

/** A small UI preference that survives reload (not server data, so not in TanStack Query). A key that belongs to a person starts with USER_UI_PREFIX, so sign-out clears it. */
export function useStoredState<T>(key: string, fallback: T) {
  const [value, setValue] = useState<T>(() => read(key, fallback));
  const set = useCallback(
    (next: T | ((prev: T) => T)) =>
      setValue((prev) => {
        const resolved = typeof next === "function" ? (next as (p: T) => T)(prev) : next;
        try {
          localStorage.setItem(key, JSON.stringify(resolved));
        } catch {
          // Storage full or blocked: the preference just won't persist.
        }
        return resolved;
      }),
    [key],
  );
  return [value, set] as const;
}
