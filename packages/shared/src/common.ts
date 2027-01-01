import { z } from "zod";

/**
 * Owner: backend. Every primary and foreign key is a Postgres `uuid`: any 8-4-4-4-12 hex value. NOT `z.uuid()`,
 * which demands RFC version bits; the database derives some ids from md5() (the customer-merge note).
 */
export const Uuid = z.guid();
export type Uuid = z.infer<typeof Uuid>;

/**
 * Owner: backend. Free text must not hold a NUL character (U+0000): Postgres cannot store it and would answer 500 (SEC-30). Use as
 * `z.string().trim().refine(...noNul)` or via `safeText()`. The API's global validation pipe also refuses NUL anywhere in a body or query
 * string, so this is the schema-level half of the same rule.
 */
export const noNul = [(v: string) => !v.includes("\u0000"), { message: "Text cannot contain a NUL character." }] as const;
/** Also refuses half of an emoji (an unpaired surrogate): it is not valid UTF-8, so Postgres would answer 500 (SEC-80). */
export const safeText = () => z.string().refine(noNul[0], noNul[1]).refine((v) => !/\p{Surrogate}/u.test(v), "Text contains a broken character.");

/**
 * Owner: backend. A UTC timestamp as an ISO 8601 string with a `Z` suffix, e.g. "2026-12-07T09:30:00.000Z".
 * Offsets like "+08:00" are rejected on purpose: the API stores and returns UTC only; the UI localises.
 */
export const IsoDateTime = z.iso.datetime({ offset: false });
export type IsoDateTime = z.infer<typeof IsoDateTime>;

/** Owner: backend. A calendar date without time, "YYYY-MM-DD" (Postgres `date`). */
export const IsoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD.")
  .refine((v) => {
    const t = Date.parse(`${v}T00:00:00.000Z`); // month 13 is NaN; 31 February rolls over to March
    return Number.isFinite(t) && new Date(t).toISOString().startsWith(v);
  }, "That date does not exist.");
export type IsoDate = z.infer<typeof IsoDate>;

/**
 * Owner: backend. RFC 9457 problem details: the body of EVERY error response
 * (Content-Type `application/problem+json`). `status` and `title` are always present.
 * `errors` lists field problems for validation failures (path is dot-joined, e.g. "source.channel").
 * `code` is a stable machine-readable reason when one exists (e.g. "invoices_total_matches").
 */
export const ProblemDetails = z.object({
  type: z.string().default("about:blank"),
  title: z.string(),
  status: z.number().int().min(400).max(599),
  detail: z.string().optional(),
  instance: z.string().optional(),
  code: z.string().optional(),
  errors: z.array(z.object({ path: z.string().max(500), message: z.string().max(1000) })).max(100).optional(),
});
export type ProblemDetails = z.infer<typeof ProblemDetails>;

/** Owner: backend. Highest page number a list accepts (bounds the SQL OFFSET; SEC-13). Use filters to go deeper. */
export const MAX_PAGE = 10_000;

/** Owner: backend. Query parameters for every paged list. `page` is 1-based and at most MAX_PAGE; `pageSize` is capped at 100. */
export const PageQuery = z.object({
  page: z.coerce.number().int().min(1).max(MAX_PAGE).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type PageQuery = z.infer<typeof PageQuery>;

/** Owner: backend. Envelope of every paged list response: `{ items, total }` (`total` = all matching rows). `items` never exceeds PageQuery.pageSize. */
export function paged<T extends z.ZodType>(item: T) {
  return z.object({ items: z.array(item).max(100), total: z.number().int().min(0) });
}
export interface Paged<T> {
  items: T[];
  total: number;
}
