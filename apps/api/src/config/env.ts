import { STRIPE_SIGNATURE_TOLERANCE_MAX_SECONDS, STRIPE_SIGNATURE_TOLERANCE_SECONDS, stripeConfigProblems } from "@dispatchly/shared";
import { z } from "zod";

/** Minimum length of an HMAC secret, in characters (HS256 wants at least 256 bits of key). */
export const MIN_SECRET_LENGTH = 32;

/** Substrings of the published placeholders and other well-known non-secrets. Compared case-insensitively. */
const PLACEHOLDER_MARKERS = ["change-me", "changeme", "change_me", "replace-me", "placeholder", "your-secret", "example"];

/**
 * Pure. Why a secret is unacceptable, or null when it is acceptable. Applies in EVERY environment (SEC-06): a
 * forgotten NODE_ENV must never relax it. The returned text never contains the secret.
 */
export function weakSecretReason(secret: string): string | null {
  const generate = "generate one with: openssl rand -base64 48";
  if (secret.length < MIN_SECRET_LENGTH) return `must be at least ${MIN_SECRET_LENGTH} random characters (${generate})`;
  const lower = secret.toLowerCase();
  if (PLACEHOLDER_MARKERS.some((m) => lower.includes(m))) return `is a placeholder value (${generate})`;
  if (new Set(secret).size < 10) return `has too little variety to be random (${generate})`;
  return null;
}

/**
 * Pure. Why a TOTP_ENCRYPTION_KEY is unacceptable, or null. It must be the canonical base64 of exactly 32 random bytes
 * (AES-256). The returned text never contains the key.
 */
export function weakTotpKeyReason(value: string): string | null {
  const generate = "generate one with: openssl rand -base64 32";
  const bytes = Buffer.from(value, "base64");
  if (bytes.length !== 32 || bytes.toString("base64") !== value) return `must be the base64 of exactly 32 random bytes (${generate})`;
  if (new Set(bytes).size < 16) return `has too little variety to be random (${generate})`;
  return null;
}

/** Express's named subnets for `trust proxy`. */
const PROXY_SUBNETS = new Set(["loopback", "linklocal", "uniquelocal"]);
const IpOrCidr = z.union([z.ipv4(), z.ipv6(), z.cidrv4(), z.cidrv6()]);

/**
 * Pure. Parses TRUST_PROXY into an Express `trust proxy` value (SEC-15): a hop count 0-5, or a comma-separated
 * list of proxy addresses/CIDRs/subnet names. `true` (trust every hop, so X-Forwarded-For is client-controlled)
 * is refused. Returns null when invalid.
 */
export function parseTrustProxy(raw: string): number | string[] | null {
  const v = raw.trim();
  if (/^\d+$/.test(v)) {
    const hops = Number(v);
    return hops <= 5 ? hops : null;
  }
  const entries = v.split(",").map((s) => s.trim()).filter(Boolean);
  if (entries.length === 0 || entries.length > 20) return null;
  return entries.every((e) => PROXY_SUBNETS.has(e) || IpOrCidr.safeParse(e).success) ? entries : null;
}

/**
 * Pure. Why PAYMENT_RETURN_URL is unacceptable, or null (docs/PAYMENTS.md §11). An absolute https URL (http only for localhost or
 * 127.0.0.1), no userinfo, no query, no fragment. It is the base of the public "thank you" and "cancelled" pages, and is never built from
 * a request. The returned text never echoes the value.
 */
export function paymentReturnUrlProblem(raw: string | undefined): string | null {
  if (raw === undefined || raw.trim() === "") return "must be set when payments are on (the base of the public thank-you page)";
  if (raw.length > 500) return "must be at most 500 characters";
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return "must be an absolute URL";
  }
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) return "must use https (http only for localhost or 127.0.0.1)";
  if (u.username !== "" || u.password !== "" || raw.includes("@")) return "must not contain a user name or password";
  if (u.search !== "" || raw.includes("?")) return "must not contain a query string";
  if (u.hash !== "" || raw.includes("#")) return "must not contain a fragment";
  return null;
}

/** Pure. The success and cancel URLs of a Checkout Session, from the boot-validated base only. */
export function paymentReturnUrls(base: string): { successUrl: string; cancelUrl: string } {
  const root = base.replace(/\/+$/, "");
  return { successUrl: `${root}/thanks`, cancelUrl: `${root}/cancelled` };
}

/** A Postgres role identifier we are willing to interpolate into `SET LOCAL ROLE` (no quoting tricks possible). */
const PG_ROLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

/**
 * Environment contract of the API. Validated once at boot; the process exits on any error.
 * Every variable here must also be listed (with a safe placeholder) in the root .env.example (owner: devops).
 */
export const EnvSchema = z
  .object({
    /**
     * Required, no default (SEC-06): a host that forgets it must not boot in a relaxed mode. Only `development`
     * turns on developer conveniences (/docs by default); `test` and `production` get the strict defaults.
     */
    NODE_ENV: z.enum(["development", "test", "production"], { error: "must be set to development, test or production" }),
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
    /**
     * Upper bound for one request transaction, in ms: Prisma's interactive-transaction timeout AND Postgres
     * statement_timeout / idle_in_transaction_session_timeout. Cannot be 0 (which would disable it; SEC-13).
     */
    DB_TX_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30_000).default(10_000),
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
    /** HMAC key for access tokens (HS256). Checked by weakSecretReason() in every environment. */
    JWT_ACCESS_SECRET: z
      .string({ error: "is required" })
      .max(512)
      .superRefine((secret, ctx) => {
        const reason = weakSecretReason(secret);
        if (reason) ctx.addIssue({ code: "custom", message: reason });
      }),
    /**
     * Keyed hash (HMAC-SHA256) pepper for refresh tokens at rest, and the root of the intake fingerprint key.
     * Same strength rule as the access secret, in every environment, and it must differ from it.
     */
    JWT_REFRESH_SECRET: z
      .string({ error: "is required" })
      .max(512)
      .superRefine((secret, ctx) => {
        const reason = weakSecretReason(secret);
        if (reason) ctx.addIssue({ code: "custom", message: reason });
      }),
    /**
     * AES-256-GCM key for the 2FA secrets in users.totpSecretEnc. Optional: without it, accounts with 2FA enrolled
     * cannot sign in (401 totp_not_supported); the second factor is never skipped. A key that is set but weak stops boot.
     */
    TOTP_ENCRYPTION_KEY: z
      .string()
      .max(128)
      .superRefine((key, ctx) => {
        const reason = weakTotpKeyReason(key);
        if (reason) ctx.addIssue({ code: "custom", message: reason });
      })
      .optional(),
    /** Refresh token lifetime in days (default 7, at most 30). A refresh token is single-use and rotates. */
    JWT_REFRESH_TTL_DAYS: z.coerce.number().int().min(1).max(30).default(7),
    /** SEC-23: a login ends this many days after it started, however often its refresh token rotates. */
    SESSION_MAX_DAYS: z.coerce.number().int().min(1).max(90).default(30),
    JWT_ISSUER: z.string().min(1).default("dispatchly-api"),
    JWT_AUDIENCE: z.string().min(1).default("dispatchly-web"),
    /** Access token lifetime in seconds (default 10 minutes, at most 15; SEC-10). Used by POST /auth/login and /auth/refresh. */
    JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().min(60).max(900).default(600),
    /**
     * Express `trust proxy` (SEC-15): how req.ip is derived for logging and the Phase 2 IP rate limit. Unset = 0 =
     * no proxy, req.ip is the socket address and X-Forwarded-For is ignored. Behind exactly one platform proxy
     * (Render/Fly) set 1. Never `true`.
     * SEC-26: production has no default. Behind a proxy, 0 would put every visitor in one rate-limit bucket, so
     * the operator must state the value (0 is accepted when it is stated: the API is reached directly).
     */
    TRUST_PROXY: z
      .string()
      .optional()
      .transform((v, ctx) => {
        if (v === undefined) return undefined;
        const parsed = parseTrustProxy(v);
        if (parsed === null) {
          ctx.addIssue({ code: "custom", message: "must be a hop count 0-5 or a comma-separated list of proxy IPs/CIDRs (loopback, linklocal, uniquelocal allowed); never true" });
          return z.NEVER;
        }
        return parsed;
      }),
    /** SEC-16: website-form leads one company accepts per hour across all addresses (spam ceiling, per process). */
    INTAKE_COMPANY_MAX_PER_HOUR: z.coerce.number().int().min(1).max(10_000).default(200),
    /**
     * Redis for BullMQ (routing, SLA timers). Required, no default: the API refuses to boot without it instead of
     * quietly doing queued work inline. Hosted Redis must use TLS (rediss://).
     */
    REDIS_URL: z
      .string({ error: "is required" })
      .min(1, "is required")
      .refine((v) => /^rediss?:\/\//.test(v), "must be a redis:// or rediss:// URL"),
    /** Run the queue workers inside this process. Set false to run the API without consuming jobs. */
    QUEUE_WORKER_ENABLED: z
      .enum(["true", "false"])
      .default("true")
      .transform((v) => v === "true"),
    /** BullMQ key prefix. Change it to keep two deployments or test runs apart on one Redis. */
    QUEUE_PREFIX: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,64}$/, "must be 1-64 letters, digits, dash or underscore")
      .default("bull"),
    /**
     * Where API rate limits are counted. "redis" (default) shares one count across every API instance, using
     * REDIS_URL and QUEUE_PREFIX. "memory" counts per process (tests and a single local instance only).
     */
    RATE_LIMIT_STORE: z.enum(["redis", "memory"]).default("redis"),
    /** Company used by POST /auth/login when the body has no companySlug (single-tenant demos). Optional. */
    LOGIN_DEFAULT_COMPANY_SLUG: z
      .string()
      .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "must be a lowercase slug")
      .max(63)
      .optional(),
    /**
     * Where job photos are stored. "local" = a directory on this machine, served through signed URLs by this API: for development, demos and a
     * single instance. A hosted deployment adds an S3-compatible adapter (see apps/api/README.md, "Photo storage") and a new value here.
     */
    STORAGE_DRIVER: z.enum(["local"]).default("local"),
    /** Directory of the local photo store (relative paths are from the API's working directory). Keep it OUTSIDE any web-served folder. */
    STORAGE_LOCAL_DIR: z.string().min(1).max(500).default(".data/photos"),
    /**
     * HMAC key for the signed local photo URLs. Optional: without it a random key is generated at boot (URLs last 5 minutes, so a restart only
     * invalidates links in flight). Set it when more than one API instance runs, so every instance accepts the others' URLs.
     */
    STORAGE_SIGNING_SECRET: z
      .string()
      .max(512)
      .superRefine((secret, ctx) => {
        const reason = weakSecretReason(secret);
        if (reason) ctx.addIssue({ code: "custom", message: reason });
      })
      .optional(),
    /**
     * SEC-37: production refuses the local photo store (photos on the container disk, unencrypted, not backed up, one instance only) unless
     * this is "true", e.g. for a single-instance throwaway demo with fictional photos.
     */
    STORAGE_ALLOW_LOCAL_IN_PRODUCTION: z
      .enum(["true", "false"])
      .optional()
      .transform((v) => v === "true"),
    /**
     * Stripe, TEST MODE ONLY (docs/PAYMENTS.md §11). Both empty = payments off: the payment routes and the webhook answer 503
     * `payments_unavailable` and the API still boots. Only one set, a key that is not test-shaped (sk_test_/rk_test_, whsec_), or payments
     * on with a bad PAYMENT_RETURN_URL stops the boot. Never logged, never echoed in a boot error.
     */
    STRIPE_SECRET_KEY: z.string().max(255).optional(),
    STRIPE_WEBHOOK_SECRET: z.string().max(255).optional(),
    /** Webhook signature tolerance in seconds: 1 to 600, default 300 (0 would switch the replay check off, so it is refused). */
    STRIPE_WEBHOOK_TOLERANCE_SECONDS: z.coerce.number().int().min(1).max(STRIPE_SIGNATURE_TOLERANCE_MAX_SECONDS).default(STRIPE_SIGNATURE_TOLERANCE_SECONDS),
    /** Base URL of the public "thank you" / "cancelled" pages a payer returns to from Stripe Checkout. Checked at boot when payments are on. */
    PAYMENT_RETURN_URL: z.string().max(500).optional(),
    /** Serve Swagger UI and the OpenAPI JSON at /docs. Defaults to on ONLY when NODE_ENV=development. */
    OPENAPI_ENABLED: z
      .enum(["true", "false"])
      .optional()
      .transform((v) => (v === undefined ? undefined : v === "true")),
  })
  .superRefine((env, ctx) => {
    if (env.JWT_REFRESH_SECRET === env.JWT_ACCESS_SECRET) {
      ctx.addIssue({ code: "custom", path: ["JWT_REFRESH_SECRET"], message: "must differ from JWT_ACCESS_SECRET" });
    }
    if (env.STORAGE_SIGNING_SECRET !== undefined && [env.JWT_ACCESS_SECRET, env.JWT_REFRESH_SECRET].includes(env.STORAGE_SIGNING_SECRET)) {
      ctx.addIssue({ code: "custom", path: ["STORAGE_SIGNING_SECRET"], message: "must differ from the JWT secrets" });
    }
    if (env.TOTP_ENCRYPTION_KEY !== undefined && [env.JWT_ACCESS_SECRET, env.JWT_REFRESH_SECRET].includes(env.TOTP_ENCRYPTION_KEY)) {
      ctx.addIssue({ code: "custom", path: ["TOTP_ENCRYPTION_KEY"], message: "must differ from the JWT secrets" });
    }
    if (env.NODE_ENV === "production" && !env.REDIS_URL.startsWith("rediss://")) {
      ctx.addIssue({ code: "custom", path: ["REDIS_URL"], message: "must use TLS (rediss://) in production" });
    }
    if (env.NODE_ENV === "production" && env.STORAGE_SIGNING_SECRET === undefined) {
      ctx.addIssue({ code: "custom", path: ["STORAGE_SIGNING_SECRET"], message: "must be set in production (each instance would otherwise sign photo links with its own random key)" });
    }
    if (env.NODE_ENV === "production" && env.STORAGE_DRIVER === "local" && !env.STORAGE_ALLOW_LOCAL_IN_PRODUCTION) {
      ctx.addIssue({ code: "custom", path: ["STORAGE_DRIVER"], message: "local photo storage is not for production; set STORAGE_ALLOW_LOCAL_IN_PRODUCTION=true only for a single-instance demo" });
    }
    if (env.NODE_ENV === "production" && env.TRUST_PROXY === undefined) {
      ctx.addIssue({ code: "custom", path: ["TRUST_PROXY"], message: "must be set in production: the number of proxies in front of the API (1 on one platform proxy, 0 only if there is none)" });
    }
    // Payments: both Stripe keys or neither; test-shaped only; a valid return URL when on (docs/PAYMENTS.md §2 step 2, §11).
    if (env.STRIPE_SECRET_KEY !== undefined || env.STRIPE_WEBHOOK_SECRET !== undefined) {
      for (const problem of stripeConfigProblems(env.STRIPE_SECRET_KEY, env.STRIPE_WEBHOOK_SECRET)) {
        const path = problem.startsWith("STRIPE_WEBHOOK_SECRET") ? "STRIPE_WEBHOOK_SECRET" : "STRIPE_SECRET_KEY";
        ctx.addIssue({ code: "custom", path: [path], message: `${problem.replace(/^STRIPE_\w+ /, "")} (payments need both Stripe keys, test mode only)` });
      }
      const urlProblem = paymentReturnUrlProblem(env.PAYMENT_RETURN_URL);
      if (urlProblem) ctx.addIssue({ code: "custom", path: ["PAYMENT_RETURN_URL"], message: urlProblem });
    }
  })
  .transform((env) => ({
    ...env,
    TRUST_PROXY: env.TRUST_PROXY ?? 0,
    OPENAPI_ENABLED: env.OPENAPI_ENABLED ?? env.NODE_ENV === "development",
    /** Derived: both Stripe keys are set (and passed the checks above). */
    PAYMENTS_ENABLED: env.STRIPE_SECRET_KEY !== undefined && env.STRIPE_WEBHOOK_SECRET !== undefined,
  }));

export type AppConfig = z.infer<typeof EnvSchema>;

/**
 * Parses the environment. Throws an Error that names the bad variables but NEVER echoes their values
 * (they are secrets or connection strings).
 */
export function loadConfig(source: Record<string, string | undefined>): AppConfig {
  // An empty value (`FOO=` in a .env file) means "not set": it gets the default, or fails if required.
  const present = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== undefined && v.trim() !== ""));
  const result = EnvSchema.safeParse(present);
  if (result.success) return result.data;
  const lines = result.error.issues.map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`);
  throw new Error(`Invalid environment configuration:\n${lines.join("\n")}`);
}
