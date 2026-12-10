import { Injectable } from "@nestjs/common";
import type { Role } from "@dispatchly/shared";
import { DbContextService } from "../db/db-context.service.js";
import type { Principal } from "./principal.js";

/** Why a verified token no longer matches the user's current state. */
export type StaleReason = "user_missing" | "user_inactive" | "role_changed" | "city_removed" | "session_revoked";

/** The user's current authorization state, as read from the database. */
export interface CurrentUserState {
  role: Role;
  active: boolean;
  cityIds: readonly string[];
  /**
   * Tokens issued before this instant are revoked (logout everywhere, password reset, role change).
   * `users.sessionsValidAfter`, bumped only by app_revoke_sessions() (db handoff 2026-12-07 Phase 2).
   */
  sessionsValidAfter?: Date | null;
}

/**
 * Pure (SEC-10). Does a verified token still describe the user? null = yes. A token may carry FEWER cities than
 * the user has now (a city was added: the token is merely narrower), never more.
 */
export function principalStaleReason(principal: Principal, issuedAt: Date, current: CurrentUserState | null): StaleReason | null {
  if (!current) return "user_missing";
  if (!current.active) return "user_inactive";
  if (current.role !== principal.role) return "role_changed";
  const now = new Set(current.cityIds.map((c) => c.toLowerCase()));
  if (principal.cityIds.some((c) => !now.has(c.toLowerCase()))) return "city_removed";
  if (current.sessionsValidAfter && issuedAt.getTime() < current.sessionsValidAfter.getTime()) return "session_revoked";
  return null;
}

/**
 * Re-checks a token's claims against the database on every authenticated request (SEC-10), so a demoted,
 * deactivated or city-removed user is cut off at their next request instead of at token expiry.
 * Called INSIDE the request transaction (one indexed primary-key read under RLS); the user can always read their own row.
 */
export interface PrincipalValidator {
  staleReason(principal: Principal, issuedAt: Date): Promise<StaleReason | null>;
}
export const PRINCIPAL_VALIDATOR = Symbol("PRINCIPAL_VALIDATOR");

@Injectable()
export class DbPrincipalValidator implements PrincipalValidator {
  constructor(private readonly db: DbContextService) {}

  async staleReason(principal: Principal, issuedAt: Date): Promise<StaleReason | null> {
    const user = await this.db.tx.user.findFirst({
      where: { id: principal.userId, companyId: principal.companyId, deletedAt: null },
      select: { role: true, active: true, sessionsValidAfter: true, cities: { select: { cityId: true } } },
    });
    const current = user
      ? { role: user.role, active: user.active, cityIds: user.cities.map((c) => c.cityId), sessionsValidAfter: user.sessionsValidAfter }
      : null;
    return principalStaleReason(principal, issuedAt, current);
  }
}
