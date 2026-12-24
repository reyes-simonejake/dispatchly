import { useState } from "react";

/**
 * Idempotency keys for money-moving requests. One key per action the person takes: trying the same thing again (same
 * fingerprint) sends the same key, so it can never move money twice; anything different, or the next action after a
 * success (`finish`), gets a new one.
 */
export function createActionKeys(make: () => string = () => crypto.randomUUID()) {
  let current: { fingerprint: string; key: string } | null = null;
  return {
    keyFor(fingerprint: string): string {
      if (current?.fingerprint !== fingerprint) current = { fingerprint, key: make() };
      return current.key;
    },
    finish(): void {
      current = null;
    },
  };
}

export function useActionKeys() {
  const [keys] = useState(() => createActionKeys());
  return keys;
}
