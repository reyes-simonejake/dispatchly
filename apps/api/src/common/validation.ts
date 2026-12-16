import { type ArgumentMetadata, StandardSchemaValidationPipe, type StandardSchemaValidationPipeOptions } from "@nestjs/common";
import { ProblemException } from "./problem-details.js";

const MAX_REPORTED_ISSUES = 50;

type Issues = Parameters<NonNullable<StandardSchemaValidationPipeOptions["exceptionFactory"]>>[0];

/** Flattens Standard Schema issues to `{ path: "source.channel", message }`, capped so huge payloads stay small. */
export function issuesToErrors(issues: Issues): Array<{ path: string; message: string }> {
  return issues.slice(0, MAX_REPORTED_ISSUES).map((issue) => ({
    path: (issue.path ?? [])
      .map((seg) => (typeof seg === "object" && seg !== null ? String(seg.key) : String(seg)))
      .join("."),
    message: issue.message.slice(0, 300),
  }));
}

const MAX_SCAN_DEPTH = 20;

/**
 * Pure. The path of the first string (value or object key) that holds a NUL character, or null. Postgres text cannot store U+0000, so
 * such a value would fail as a 500 deep in the database; it is refused up front as a 400 instead (SEC-30).
 */
export function findNulPath(value: unknown, path: string[] = [], depth = 0): string | null {
  if (typeof value === "string") return value.includes("\u0000") ? path.join(".") : null;
  if (depth > MAX_SCAN_DEPTH || typeof value !== "object" || value === null) return null;
  for (const [key, child] of Object.entries(value)) {
    if (key.includes("\u0000")) return [...path, "(key)"].join(".");
    const hit = findNulPath(child, [...path, key], depth + 1);
    if (hit !== null) return hit;
  }
  return null;
}

const validationProblem = (errors: Array<{ path: string; message: string }>) =>
  new ProblemException({ type: "about:blank", title: "Bad Request", status: 400, detail: "The request is invalid.", code: "validation_failed", errors });

/** Refuses NUL characters in bodies and query strings before the schema runs. Route params are left to their handlers: a public token
 * must stay a uniform 404, never a 400. */
class NulSafeValidationPipe extends StandardSchemaValidationPipe {
  override transform<T = unknown>(value: T, metadata: ArgumentMetadata): Promise<T> {
    if (metadata.type === "body" || metadata.type === "query") {
      const at = findNulPath(value);
      if (at !== null) throw validationProblem([{ path: at, message: "Text cannot contain a NUL character." }]);
    }
    return super.transform(value, metadata);
  }
}

/**
 * Global pipe: validates every `@Body/@Query/@Param({ schema })` against its Zod schema from @dispatchly/shared and
 * hands the handler the PARSED value (trimmed, defaulted, unknown keys stripped). Failures become a 400 problem.
 */
export function createValidationPipe(): StandardSchemaValidationPipe {
  return new NulSafeValidationPipe({
    transform: true,
    exceptionFactory: (issues) => validationProblem(issuesToErrors(issues)),
  });
}
