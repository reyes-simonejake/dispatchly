import { z } from "zod";

/** Placeholder secrets from .env.example. Booting production with one of these is refused. */
const PLACEHOLDER_SECRETS = new Set(["change-me", "change-me-too", "changeme", "secret"]);

/** A Postgres role identifier we are willing to interpolate into `SET LOCAL ROLE` (no quoting tricks possible). */
const PG_ROLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

/**
 * Environment contract of the API. Validated once at boot; the process exits on any error.
 * Every variable here must also be listed (with a safe placeholder) in the root .env.example (owner: devops).
 */
export const EnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    /** Runtime connection. Should log in as `dispatchly_app`; see DB_APP_ROLE for the fallback. */
    DATABASE_URL: z
      .string()
      .min(1)
      .refine((v) => v.startsWith("postgresql://") || v.startsWith("postgres://"), "must be a postgres:// URL"),
    /**
     * Non-owner, non-BYPASSRLS role every request transaction switches to with `SET LOCAL ROLE`.
     * Makes RLS apply even when DATABASE_URL logs in as a member of it (e.g. the local superuser).
     */
    DB_APP_ROLE: z.string().regex(PG_ROLE_NAME, "must be a plain lowercase Postgres role name").default("dispatchly_app"),
    /** Upper bound for one request transaction, in ms. */
    DB_TX_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60_000).default(10_000),
    /** Comma-separated browser origins allowed by CORS. Empty = no cross-origin browser access. */
    CORS_ORIGINS: z
      .string()
      .default("")
      .transform((v) =>
        v
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      )
      .pipe(z.array(z.url()).max(20)),
    /** HMAC key for access tokens (HS256). */
    JWT_ACCESS_SECRET: z.string().min(8),
    JWT_ISSUER: z.string().min(1).default("dispatchly-api"),
    JWT_AUDIENCE: z.string().min(1).default("dispatchly-web"),
    /** Access token lifetime in seconds (default 15 minutes). Used by the Phase 2 login endpoint. */
    JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
    /** Serve Swagger UI and the OpenAPI JSON at /docs. Defaults to on outside production. */
    OPENAPI_ENABLED: z
      .enum(["true", "false"])
      .optional()
      .transform((v) => (v === undefined ? undefined : v === "true")),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV !== "production") return;
    if (env.JWT_ACCESS_SECRET.length < 32 || PLACEHOLDER_SECRETS.has(env.JWT_ACCESS_SECRET)) {
      ctx.addIssue({
        code: "custom",
        path: ["JWT_ACCESS_SECRET"],
        message: "must be a random value of at least 32 characters in production",
      });
    }
  })
  .transform((env) => ({ ...env, OPENAPI_ENABLED: env.OPENAPI_ENABLED ?? env.NODE_ENV !== "production" }));

export type AppConfig = z.infer<typeof EnvSchema>;

/**
 * Parses the environment. Throws an Error that names the bad variables but NEVER echoes their values
 * (they are secrets or connection strings).
 */
export function loadConfig(source: Record<string, string | undefined>): AppConfig {
  const result = EnvSchema.safeParse(source);
  if (result.success) return result.data;
  const lines = result.error.issues.map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`);
  throw new Error(`Invalid environment configuration:\n${lines.join("\n")}`);
}
