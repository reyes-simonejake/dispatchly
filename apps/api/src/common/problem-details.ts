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
      problem: { type: "about:blank", title: db.title, status: db.status, detail: db.detail, code: db.code, ...db.extra, instance },
      logAsError: db.status >= 500 || db.logAsError === true,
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

const UUID_SEGMENT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The path to log and to echo as `instance` (SEC-31): the ROUTE PATTERN when one matched (`/quotes/public/:token`), so a public quote token
 * or a signed photo link never lands in logs or responses. Without a matched route, any long segment that is not a plain id is masked.
 */
export function safeRequestPath(req: Pick<Request, "path" | "baseUrl"> & { route?: { path?: unknown } } | undefined): string | undefined {
  if (!req) return undefined;
  const pattern = req.route?.path;
  if (typeof pattern === "string") return `${req.baseUrl ?? ""}${pattern}` || "/";
  if (typeof req.path !== "string") return undefined;
  return req.path
    .split("/")
    .map((seg) => (seg.length >= 20 && !UUID_SEGMENT.test(seg) ? ":redacted" : seg))
    .join("/");
}

/** Global filter: EVERY error leaves the API as `application/problem+json` (RFC 9457). */
@Catch()
export class ProblemDetailsFilter implements ExceptionFilter {
  private readonly logger = new Logger("ProblemDetails");

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const req = http.getRequest<Request>();
    // Route pattern only: query strings can carry personal data and paths can carry tokens (SEC-31).
    const path = safeRequestPath(req);
    const { problem, logAsError } = toProblem(exception, path);
    if (logAsError) {
      this.logger.error({ msg: "request failed", method: req?.method, path, status: problem.status, ...describeForLog(exception) });
    }
    if (res.headersSent) return;
    if (exception instanceof ProblemException && exception.retryAfterSec) res.setHeader("Retry-After", String(exception.retryAfterSec));
    res.status(problem.status).type(PROBLEM_CONTENT_TYPE).send(JSON.stringify(problem));
  }
}
