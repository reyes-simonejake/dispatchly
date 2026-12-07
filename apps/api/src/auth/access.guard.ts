import { type CanActivate, type ExecutionContext, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Role } from "@dispatchly/shared";
import { ProblemException } from "../common/problem-details.js";
import { CITY_SCOPE, type CityScopeOptions, IS_PUBLIC, ROLES } from "./decorators.js";
import { canAccessCity, type Principal } from "./principal.js";
import type { AuthenticatedRequest } from "./request.js";

/**
 * Pure: reads the city id a request names, per @CityScoped options. undefined = not named (RLS still scopes the
 * query). A present but non-string value (e.g. an array) becomes "" so it is denied for every non-admin.
 */
export function readCityId(req: Pick<AuthenticatedRequest, "params" | "query" | "body">, opts: CityScopeOptions): string | undefined {
  const source: unknown = opts.from === "param" ? req.params : opts.from === "query" ? req.query : req.body;
  if (typeof source !== "object" || source === null) return undefined;
  const value = (source as Record<string, unknown>)[opts.key];
  if (value === undefined) return undefined;
  return typeof value === "string" ? value : "";
}

/** Pure: the authorization decision for one request. Returns null when allowed, or the reason it is denied. */
export function accessDecision(
  principal: Principal,
  roles: readonly Role[] | undefined,
  cityId: string | undefined,
): null | "role" | "city" {
  if (roles && roles.length > 0 && !roles.includes(principal.role)) return "role";
  if (cityId !== undefined && !canAccessCity(principal, cityId)) return "city";
  return null;
}

/**
 * Global guard, runs after JwtAuthGuard: @Roles(...) and @CityScoped(...). Coarse API-level check; Postgres RLS
 * enforces the same rules again on every row, so a missing decorator never exposes another city's data.
 */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!req.principal) return false; // JwtAuthGuard did not run or failed: deny.

    const roles = this.reflector.getAllAndOverride<Role[] | undefined>(ROLES, targets);
    const scope = this.reflector.getAllAndOverride<CityScopeOptions | undefined>(CITY_SCOPE, targets);
    const denied = accessDecision(req.principal, roles, scope ? readCityId(req, scope) : undefined);
    if (denied) {
      throw new ProblemException({
        type: "about:blank",
        title: "Forbidden",
        status: 403,
        detail: denied === "role" ? "Your role cannot do this." : "You do not have access to this city.",
        code: denied === "role" ? "role_forbidden" : "city_forbidden",
      });
    }
    return true;
  }
}
