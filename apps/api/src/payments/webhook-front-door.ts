import type { ProblemDetails } from "@dispatchly/shared";
import express, { type NextFunction, type Request, type RequestHandler, type Response } from "express";
import { clientAddressKey } from "../common/client-address.js";
import { PROBLEM_CONTENT_TYPE } from "../common/problem-details.js";
import type { SharedLimiter } from "../ratelimit/rate-limit.service.js";

/** THE webhook route. Exactly this path, POST only (docs/PAYMENTS.md §2 step 1, SEC-47). */
export const WEBHOOK_PATH = "/webhooks/stripe";
/** Largest webhook body read. Stripe events are a few KB; a 40 KB event must pass (the global JSON parser stops at 32 KB). */
export const WEBHOOK_BODY_LIMIT = "256kb";
/** Per client address, far above Stripe's bursts. */
export const WEBHOOK_RATE_LIMIT = { limit: 600, windowSec: 60 } as const;

/** Pure. Is this exactly `POST /webhooks/stripe` (no trailing slash, no sub-path; a query string does not change the path)? */
export function isWebhookRequest(method: string, originalUrl: string): boolean {
  if (method !== "POST") return false;
  const q = originalUrl.indexOf("?");
  return (q === -1 ? originalUrl : originalUrl.slice(0, q)) === WEBHOOK_PATH;
}

function sendProblem(res: Response, status: number, title: string, code: string, detail: string, retryAfterSec?: number): void {
  const problem: ProblemDetails = { type: "about:blank", title, status, detail, code, instance: WEBHOOK_PATH };
  if (retryAfterSec) res.setHeader("Retry-After", String(retryAfterSec));
  res.status(status).type(PROBLEM_CONTENT_TYPE).send(JSON.stringify(problem));
}

/**
 * The front door, mounted in configureApp BEFORE the global JSON parser (setup-app.ts `useBodyParser("json", …)`), in this order:
 *   1. the shared rate limiter keyed on req.ip (TRUST_PROXY rules, SEC-15), fail closed: a limiter that cannot count answers 503 and
 *      Stripe retries. It runs first, so an unauthenticated client cannot make us buffer 256 KB per request.
 *   2. express.raw({ type: "application/json", limit: "256kb" }): req.body stays the untouched Buffer the signature covers, and the
 *      global 32 KB JSON parser then skips the request (body-parser marks it as read). Over 256 KB = 413, the body is never logged.
 * Every other request passes straight through.
 */
export function webhookFrontDoor(limiter: SharedLimiter | null): RequestHandler {
  const raw = express.raw({ type: "application/json", limit: WEBHOOK_BODY_LIMIT });
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!isWebhookRequest(req.method, req.originalUrl)) return next();
    if (limiter === null) return sendProblem(res, 503, "Service Unavailable", "payments_unavailable", "Payments are temporarily unavailable.", 30);
    limiter.hit(clientAddressKey(req.ip)).then(
      (r) => {
        if (!r.allowed) return sendProblem(res, 429, "Too Many Requests", "too_many_requests", `Too many requests. Try again in ${r.retryAfterSec} seconds.`, r.retryAfterSec);
        raw(req, res, (err?: unknown) => {
          if (err === undefined || err === null) return next();
          // body-parser errors carry the raw body (`err.body`) on parse failures: it is never logged or echoed. Only the status is used.
          const status = typeof (err as { status?: unknown }).status === "number" ? (err as { status: number }).status : 400;
          if (status === 413) return sendProblem(res, 413, "Content Too Large", "payload_too_large", "The request body is too large.");
          if (status === 415) return sendProblem(res, 415, "Unsupported Media Type", "unsupported_media_type", "Send the request as application/json.");
          return sendProblem(res, 400, "Bad Request", "webhook_signature_invalid", "The webhook signature is missing or invalid.");
        });
      },
      () => sendProblem(res, 503, "Service Unavailable", "rate_limit_unavailable", "This is temporarily unavailable. Try again in 30 seconds.", 30),
    );
  };
}
