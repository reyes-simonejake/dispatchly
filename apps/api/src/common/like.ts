/**
 * Pure. Makes user text literal inside a Prisma `contains` / `startsWith` / `endsWith` filter on PostgreSQL.
 *
 * Prisma 6 does NOT escape LIKE wildcards: `contains: "%"` is sent as the pattern `%%%` and matches every row (checked against Postgres 16
 * for this change). Postgres's default LIKE escape character is the backslash, so the backslash itself is escaped first, then `%` and `_`.
 * The value still travels as a bound parameter (never spliced into SQL); this only stops the user's text acting as a pattern.
 */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}
