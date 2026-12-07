import { SessionRole, Uuid } from "@dispatchly/shared";
import { z } from "zod";
import type { Principal } from "../auth/principal.js";

/**
 * What the database needs to know about the caller, set per transaction as Postgres session variables
 * (`app.company_id`, `app.user_id`, `app.role`, `app.city_ids`) that the RLS policies read.
 */
export interface DbSessionContext {
  companyId: string;
  /** null only for SYSTEM work (webhooks, workers, public intake). */
  userId: string | null;
  role: SessionRole;
  cityIds: readonly string[];
}

/** The exact strings passed to set_config, in order. */
export interface SessionSettings {
  companyId: string;
  userId: string;
  role: SessionRole;
  cityIds: string;
}

const ContextSchema = z
  .object({
    companyId: Uuid,
    userId: Uuid.nullable(),
    role: SessionRole,
    cityIds: z.array(Uuid).max(50),
  })
  .refine((c) => c.role === "SYSTEM" || c.userId !== null, { message: "userId is required unless role is SYSTEM", path: ["userId"] })
  .refine((c) => c.role !== "SYSTEM" || c.userId === null, { message: "SYSTEM context has no user", path: ["userId"] });

/**
 * Pure. Validates a context and renders the set_config values. Throws on anything malformed, so a bad
 * context can never reach Postgres (where an empty/invalid value would just fail closed anyway).
 * cityIds are de-duplicated and sorted for stable output; '' means "no cities".
 */
export function buildSessionSettings(ctx: DbSessionContext): SessionSettings {
  const parsed = ContextSchema.safeParse({ ...ctx, cityIds: [...ctx.cityIds] });
  if (!parsed.success) {
    throw new Error(`Invalid DB session context: ${parsed.error.issues.map((i) => i.path.join(".") || i.message).join(", ")}`);
  }
  const c = parsed.data;
  return {
    companyId: c.companyId,
    userId: c.userId ?? "",
    role: c.role,
    cityIds: [...new Set(c.cityIds.map((id) => id.toLowerCase()))].sort().join(","),
  };
}

/** Context for an authenticated request. Takes the role from the verified principal; SYSTEM is impossible here. */
export function contextFromPrincipal(p: Principal): DbSessionContext {
  return { companyId: p.companyId, userId: p.userId, role: p.role, cityIds: p.cityIds };
}

/**
 * Context for trusted server work in ONE company: Stripe webhooks, queue workers, public lead intake
 * (company resolved from the widget key). Never build this from a client-supplied role.
 */
export function systemContext(companyId: string): DbSessionContext {
  return { companyId, userId: null, role: "SYSTEM", cityIds: [] };
}

const PG_ROLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

/** `SET LOCAL ROLE` cannot take a bind parameter, so the name is allow-listed and quoted. */
export function setLocalRoleSql(role: string): string {
  if (!PG_ROLE_NAME.test(role)) throw new Error("Invalid database role name");
  return `SET LOCAL ROLE "${role}"`;
}
