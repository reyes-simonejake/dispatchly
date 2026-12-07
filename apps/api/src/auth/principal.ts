import { Role, Uuid } from "@dispatchly/shared";
import { z } from "zod";

/**
 * The verified caller. Built ONLY from a verified access token (never from headers, query or body).
 * `role` is a login Role: SYSTEM can never appear here.
 */
export interface Principal {
  userId: string;
  companyId: string;
  role: Role;
  cityIds: readonly string[];
}

/** Claims we put in (and require from) an access token. Unknown claims are ignored. */
export const AccessTokenClaims = z.object({
  sub: Uuid,
  cid: Uuid,
  role: Role,
  cities: z.array(Uuid).max(50),
});
export type AccessTokenClaims = z.infer<typeof AccessTokenClaims>;

/** ADMIN sees every city of the company; everyone else only the cities in their token. */
export function canAccessCity(principal: Principal, cityId: string): boolean {
  return principal.role === "ADMIN" || principal.cityIds.includes(cityId);
}
