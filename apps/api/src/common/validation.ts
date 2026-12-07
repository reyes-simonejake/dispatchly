import { StandardSchemaValidationPipe, type StandardSchemaValidationPipeOptions } from "@nestjs/common";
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

/**
 * Global pipe: validates every `@Body/@Query/@Param({ schema })` against its Zod schema from @dispatchly/shared and
 * hands the handler the PARSED value (trimmed, defaulted, unknown keys stripped). Failures become a 400 problem.
 */
export function createValidationPipe(): StandardSchemaValidationPipe {
  return new StandardSchemaValidationPipe({
    transform: true,
    exceptionFactory: (issues) =>
      new ProblemException({
        type: "about:blank",
        title: "Bad Request",
        status: 400,
        detail: "The request is invalid.",
        code: "validation_failed",
        errors: issuesToErrors(issues),
      }),
  });
}
