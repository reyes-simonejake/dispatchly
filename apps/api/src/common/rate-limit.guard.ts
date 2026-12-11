import { type CanActivate, type ExecutionContext, Injectable, SetMetadata } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Response } from "express";
import type { AuthenticatedRequest } from "../auth/request.js";
import { clientAddressKey } from "./client-address.js";
import { RateLimitService, type SharedLimiter } from "../ratelimit/rate-limit.service.js";
import { ProblemException } from "./problem-details.js";

export const RATE_LIMIT = "dispatchly:rateLimit";
export const SKIP_RATE_LIMIT = "dispatchly:skipRateLimit";

export interface RateLimitOptions {
  /** Max requests per window per client address. */
  limit: number;
  windowSec: number;
  /**
   * What to do when the shared counter store (Redis) is down. Default: count per instance and keep serving. Use
   * "closed" only for public routes that must never run unlimited (lead intake): they answer 503 + Retry-After.
   */
  onDown?: "memory" | "closed";
}

/** Tighter (or looser) per-address limit for one route. Counted separately from the default. */
export const RateLimit = (options: RateLimitOptions) => SetMetadata(RATE_LIMIT, options);
/** No limit (health probes). */
export const SkipRateLimit = () => SetMetadata(SKIP_RATE_LIMIT, true);

export const DEFAULT_IP_LIMIT: RateLimitOptions = { limit: 240, windowSec: 60 };
export const DEFAULT_USER_LIMIT: RateLimitOptions = { limit: 600, windowSec: 60 };

export function tooManyRequests(retryAfterSec: number): ProblemException {
  return new ProblemException({
    type: "about:blank",
    title: "Too Many Requests",
    status: 429,
    detail: `Too many requests. Try again in ${retryAfterSec} seconds.`,
    code: "too_many_requests",
  }, retryAfterSec);
}

function setRetryAfter(context: ExecutionContext, sec: number): void {
  const res = context.switchToHttp().getResponse<Response>();
  res.setHeader("Retry-After", String(sec));
}

/**
 * Global guard, runs FIRST (before authentication): counts every request per client address (`req.ip`, which
 * honours TRUST_PROXY and nothing else, SEC-15; IPv6 by /64) in the shared store, so N API instances enforce ONE
 * limit. A route may set its own limit with @RateLimit; those counters are separate per route so a noisy route
 * cannot lock a client out of the others.
 */
@Injectable()
export class IpRateLimitGuard implements CanActivate {
  private readonly defaults: SharedLimiter;

  constructor(
    private readonly reflector: Reflector,
    private readonly limits: RateLimitService,
  ) {
    this.defaults = limits.limiter("ip", DEFAULT_IP_LIMIT.limit, DEFAULT_IP_LIMIT.windowSec);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== "http") return true;
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(SKIP_RATE_LIMIT, targets)) return true;
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const ip = clientAddressKey(req.ip);
    const own = this.reflector.getAllAndOverride<RateLimitOptions | undefined>(RATE_LIMIT, targets);
    const limiter = own
      ? this.limits.limiter(`ip:${context.getClass().name}.${context.getHandler().name}`, own.limit, own.windowSec, { onDown: own.onDown ?? "memory" })
      : this.defaults;
    const r = await limiter.hit(ip); // a "closed" limit with the store down throws a 503 problem (the filter adds Retry-After)
    if (!r.allowed) {
      setRetryAfter(context, r.retryAfterSec);
      throw tooManyRequests(r.retryAfterSec);
    }
    return true;
  }
}

/** Global guard, runs after authentication: a per-user ceiling so one stolen or runaway token cannot flood the API. */
@Injectable()
export class UserRateLimitGuard implements CanActivate {
  private readonly limiter: SharedLimiter;

  constructor(
    private readonly reflector: Reflector,
    limits: RateLimitService,
  ) {
    this.limiter = limits.limiter("user", DEFAULT_USER_LIMIT.limit, DEFAULT_USER_LIMIT.windowSec);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== "http") return true;
    if (this.reflector.getAllAndOverride<boolean>(SKIP_RATE_LIMIT, [context.getHandler(), context.getClass()])) return true;
    const principal = context.switchToHttp().getRequest<AuthenticatedRequest>().principal;
    if (!principal) return true; // public route: the per-address guard already counted it
    const r = await this.limiter.hit(principal.userId);
    if (!r.allowed) {
      setRetryAfter(context, r.retryAfterSec);
      throw tooManyRequests(r.retryAfterSec);
    }
    return true;
  }
}
