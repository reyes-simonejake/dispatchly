import type { ProblemDetails } from "@dispatchly/shared";
import type { NextFunction, Request, Response } from "express";
import { PROBLEM_CONTENT_TYPE, safeRequestPath } from "./problem-details.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
/** Path prefix of the local photo store's signed upload route. */
export const LOCAL_UPLOAD_PREFIX = "/storage/local/";
const JSON_TYPE = /^application\/([a-z0-9.+-]+\+)?json\s*(;|$)/i;

/** Pure. May this request's body be read? Only JSON; a request without a body and without a type is fine. */
export function bodyTypeAllowed(method: string, contentType: string | undefined, hasBody: boolean): boolean {
  if (SAFE_METHODS.has(method.toUpperCase())) return true;
  if (contentType === undefined) return !hasBody;
  return JSON_TYPE.test(contentType);
}

/**
 * SEC-25: a web page elsewhere can post a form (urlencoded, multipart, text/plain) to this API without a CORS
 * preflight; it cannot send application/json without one. Everything else is 415 before any body is parsed.
 */
export function jsonOnly(req: Request, res: Response, next: NextFunction): void {
  // The one exception: the signed upload URL of the local photo store takes the raw image bytes (the token binds the exact content type and size).
  if (req.method === "PUT" && req.path.startsWith(LOCAL_UPLOAD_PREFIX)) return next();
  const length = Number(req.headers["content-length"] ?? 0);
  const hasBody = length > 0 || req.headers["transfer-encoding"] !== undefined;
  if (bodyTypeAllowed(req.method, req.headers["content-type"], hasBody)) return next();
  const problem: ProblemDetails = { type: "about:blank", title: "Unsupported Media Type", status: 415, detail: "Send the request as application/json.", code: "unsupported_media_type", instance: safeRequestPath(req) };
  res.status(415).type(PROBLEM_CONTENT_TYPE).send(JSON.stringify(problem));
}
