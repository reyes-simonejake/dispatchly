/** Date ranges for reconciliation, which counts in UTC days (`YYYY-MM-DD`). */
export const utcDay = (at: number) => new Date(at).toISOString().slice(0, 10);

/** The last `days` days, today included. */
export const lastDays = (days: number, now: number) => ({ from: utcDay(now - (days - 1) * 86_400_000), to: utcDay(now) });
