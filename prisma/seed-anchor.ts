/** The seed's "now". The story is a working week, so "now" is always a Monday at 09:00 UTC. */
const DAY = 86_400_000;
const NINE = 9 * 3_600_000;
/** Mon 1 June 2026, 09:00 UTC: what CI, the tests and verify.ts expect. */
export const DEFAULT_ANCHOR = Date.UTC(2026, 5, 1, 9);

/**
 * SEED_ANCHOR: empty = the fixed default; `today` = the latest Monday 09:00 UTC that has passed (nothing in the history is in the future);
 * or a past Monday as YYYY-MM-DD.
 */
export function seedAnchor(value = process.env.SEED_ANCHOR, now = Date.now()): number {
  if (!value) return DEFAULT_ANCHOR;
  if (value === "today") {
    const weeks = Math.floor((now - DEFAULT_ANCHOR) / (7 * DAY));
    return DEFAULT_ANCHOR + weeks * 7 * DAY;
  }
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00Z`) : Number.NaN;
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== value || new Date(ms).getUTCDay() !== 1) {
    throw new Error(`SEED_ANCHOR must be empty, "today" or a Monday as YYYY-MM-DD, not "${value}"`);
  }
  // The database refuses pay for a period that has not ended.
  if (ms + NINE > now) throw new Error(`SEED_ANCHOR ${value} 09:00 UTC is still to come`);
  return ms + NINE;
}
