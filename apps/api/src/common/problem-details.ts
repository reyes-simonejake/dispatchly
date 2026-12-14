import { STATUS_CODES } from "node:http";
import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from "@nestjs/common";
import type { ProblemDetails } from "@dispatchly/shared";
import type { Request, Response } from "express";
import { extractSqlState, mapDatabaseError } from "./db-errors.js";

export const PROBLEM_CONTENT_TYPE = "application/problem+json";

/** An HttpException that carries a full problem body (validation errors, a stable `code`). */
export class ProblemException extends HttpException {
  /** `retryAfterSec` becomes the Retry-After header. */
  constructor(
    readonly problem: ProblemDetails & Record<string, unknown>,
    readonly retryAfterSec?: number,
  ) {
    super(problem, problem.status);
  }
}

/** Standard reason phrase for a status, e.g. 404 -> "Not Found". */
export function reasonPhrase(status: number): string {
  return STATUS_CODES[status] ?? "Error";
}

function detailFromHttpException(ex: HttpException): string | undefined {
  const body = ex.getResponse();
  if (typeof body === "string") return body;
  if (typeof body === "object" && body !== null && "message" in body) {
    const m = (body as { message: unknown }).message;
    if (typeof m === "string") return m;
    if (Array.isArray(m)) return m.filter((x) => typeof x === "string").join("; ");
  }
  return undefined;
}

/**
 * Pure: turns any thrown value into the problem-details body plus what (if anything) to log.
 * 5xx responses never reveal internals; their detail is generic.
 */
export function toProblem(exception: unknown, instance?: string): { problem: ProblemDetails; logAsError: boolean } {
  if (exception instanceof ProblemException) {
    return { problem: { ...exception.problem, instance }, logAsError: exception.problem.status >= 500 };
  }
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const problem: ProblemDetails = { type: "about:blank", title: reasonPhrase(status), status, instance };
    if (status < 500) {
      const detail = detailFromHttpException(exception);
      if (detail && detail !== problem.title) problem.detail = detail;
    }
    return { problem, logAsError: status >= 500 };
  }
  const db = mapDatabaseError(exception);
  if (db) {
    return {
      problem: { type: "about:blank", title: db.title, status: db.status, detail: db.detail, code: db.code, instance },
      logAsError: db.status >= 500,
    };
  }
  const status = HttpStatus.INTERNAL_SERVER_ERROR;
  return {
    problem: { type: "about:blank", title: reasonPhrase(status), status, detail: "Something went wrong on our side.", instance },
    logAsError: true,
  };
}

/** Safe summary of an error for logs: no Prisma/Postgres message text (it may hold personal data). */
export function describeForLog(exception: unknown): Record<string, unknown> {
  if (typeof exception !== "object" || exception === null) return { type: typeof exception };
  const e = exception as { name?: unknown; code?: unknown; stack?: unknown };
  const name = typeof e.name === "string" ? e.name : "Error";
  const isPrisma = name.startsWith("PrismaClient");
  return {
    name,
    code: typeof e.code === "string" ? e.code : undefined,
    sqlState: extractSqlState(exception),
    stack: isPrisma ? undefined : typeof e.stack === "string" ? e.stack : undefined,
  };
}

/** Global filter: EVERY error leaves the API as `application/problem+json` (RFC 9457). */
@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger("ProblemDetails");

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const req = http.getRequest<Request>();
    // Path only: query strings can carry personal data.
    const { problem, logAsError } = toProblem(exception, req?.path);
    if (logAsError) {
      this.logger.error({ msg: "request failed", method: req?.method, path: req?.path, status: problem.status, ...describeForLog(exception) });
    }
    if (res.headersSent) return;
    if (exception instanceof ProblemException && exception.retryAfterSec) res.setHeader("Retry-After", String(exception.retryAfterSec));
    res.status(problem.status).type(PROBLEM_CONTENT_TYPE).send(JSON.stringify(problem));
  }
}
