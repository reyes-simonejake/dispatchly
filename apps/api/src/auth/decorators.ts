import { createParamDecorator, type ExecutionContext, SetMetadata } from "@nestjs/common";
import type { Role } from "@dispatchly/shared";
import type { Principal } from "./principal.js";
import type { AuthenticatedRequest } from "./request.js";

export const IS_PUBLIC = "dispatchly:isPublic";
export const ROLES = "dispatchly:roles";
export const CITY_SCOPE = "dispatchly:cityScope";

/** No token required. The route gets NO database context; use DbContextService.runAsSystem() if it needs data. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Only these roles may call the route (checked by AccessGuard after authentication). */
export const Roles = (...roles: [Role, ...Role[]]) => SetMetadata(ROLES, roles);

export interface CityScopeOptions {
  /** Where the city id is read from. */
  from: "param" | "query" | "body";
  /** Field name, e.g. "cityId". */
  key: string;
}
/** The request names a city; AccessGuard rejects it (403) unless the caller may access that city. RLS backs this up. */
export const CityScoped = (options: CityScopeOptions) => SetMetadata(CITY_SCOPE, options);

/** The verified caller. Only valid on authenticated routes. */
export const CurrentPrincipal = createParamDecorator((_: unknown, ctx: ExecutionContext): Principal => {
  const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
  if (!req.principal) throw new Error("CurrentPrincipal used on a route without authentication");
  return req.principal;
});
