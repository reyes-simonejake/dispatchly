import { createHmac, randomUUID } from "node:crypto";
import { Inject, Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import type { LoginInput, LoginResponse, Role, Session } from "@dispatchly/shared";
import { clientAddressKey } from "../common/client-address.js";
import { RateLimitService, type SharedLimiter } from "../ratelimit/rate-limit.service.js";
import { ProblemException } from "../common/problem-details.js";
import { APP_CONFIG, type AppConfig } from "../config/config.module.js";
import { AuditService } from "../db/audit.service.js";
import { DbContextService, type Tx } from "../db/db-context.service.js";
import { AccessTokenService } from "./access-token.service.js";
import { PasswordService } from "./password.service.js";
import { PRINCIPAL_VALIDATOR, type PrincipalValidator } from "./principal-validator.js";
import type { Principal } from "./principal.js";
import { decideRefresh, generateRefreshToken, hashRefreshToken, refreshExpiry, sessionEnd } from "./refresh-token.js";
import { decryptTotpSecret, matchTotpStep } from "./totp.js";

/**
 * SEC-22. Login attempts per account FROM ONE ADDRESS in 15 minutes (in addition to the per-address route limit).
 * Keyed on both, so a stranger guessing at an account locks out their own address, not its owner.
 */
export const LOGIN_ACCOUNT_LIMIT = 10;
/** Attempts per account from ALL addresses together in 15 minutes: the ceiling against a distributed guesser. */
export const LOGIN_ACCOUNT_CEILING = 100;
/** Wrong 2FA codes per account in 15 minutes, any address. Only someone holding the password can reach this. */
export const TOTP_FAILURE_LIMIT = 10;
export const LOGIN_ACCOUNT_WINDOW_MS = 15 * 60 * 1000;

const unauthorized = (code: string, detail: string) =>
  new ProblemException({ type: "about:blank", title: "Unauthorized", status: 401, detail, code });

/** The same answer for every way a login can fail, so accounts cannot be enumerated. */
const invalidCredentials = () => unauthorized("invalid_credentials", "The email or password is not right.");
const totpInvalid = () => unauthorized("totp_invalid", "That code is not right or was already used. Wait for the next one.");
const refreshInvalid = () => unauthorized("refresh_invalid", "Sign in again.");
const refreshReused = () => unauthorized("refresh_reused", "This session was closed. Sign in again.");

interface ClientInfo {
  userAgent: string | undefined;
  /** Login only: the second half of the lockout key. */
  ip?: string | undefined;
}

const loginLocked = (retryAfterSec: number) =>
  new ProblemException(
    { type: "about:blank", title: "Too Many Requests", status: 429, detail: `Too many sign-in attempts. Try again in ${retryAfterSec} seconds.`, code: "too_many_requests" },
    retryAfterSec,
  );

interface LoginRow {
  id: string;
  companyId: string;
  role: Role;
  active: boolean;
  passwordHash: string;
  totpSecretEnc: string | null;
}

interface UserRow {
  id: string;
  name: string;
  email: string;
  role: Role;
  active: boolean;
  cityIds: string[];
}

type RotateOutcome = { kind: "ok"; response: LoginResponse } | { kind: "reuse"; userId: string } | { kind: "invalid" } | { kind: "expired" };

/**
 * Login, refresh-token rotation and logout. Everything here runs before (or instead of) a normal request session:
 * credential lookups go through the SECURITY DEFINER functions as the bare app role (`runPreSession`); token writes
 * run under SYSTEM for exactly one company (`runAsSystem`), because `refresh_tokens` is SYSTEM-only by RLS.
 * SEC-24: failed logins, lockouts, refresh reuse and logout are logged and audited. No password, token, email or
 * address is ever logged or put in an error: an account is named by user id, or by a keyed hash of its email.
 */
@Injectable()
export class AuthService implements OnModuleDestroy {
  private readonly log = new Logger(AuthService.name);
  /** One write at a time, so a burst of bad passwords holds at most one pooled connection. */
  private securityWrites: Promise<unknown> = Promise.resolve();
  private readonly pairLimiter: SharedLimiter;
  private readonly accountLimiter: SharedLimiter;
  private readonly totpFailures: SharedLimiter;

  constructor(
    private readonly db: DbContextService,
    private readonly audit: AuditService,
    private readonly tokens: AccessTokenService,
    private readonly passwords: PasswordService,
    @Inject(PRINCIPAL_VALIDATOR) private readonly validator: PrincipalValidator,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    limits: RateLimitService,
  ) {
    const windowSec = LOGIN_ACCOUNT_WINDOW_MS / 1000;
    this.pairLimiter = limits.limiter("login:pair", LOGIN_ACCOUNT_LIMIT, windowSec);
    this.accountLimiter = limits.limiter("login:account", LOGIN_ACCOUNT_CEILING, windowSec);
    this.totpFailures = limits.limiter("login:totp", TOTP_FAILURE_LIMIT, windowSec);
  }

  /** Lets queued security events reach the database before it disconnects. */
  async onModuleDestroy(): Promise<void> {
    await this.securityWrites;
  }

  async login(input: LoginInput, client: ClientInfo, now: Date = new Date()): Promise<LoginResponse> {
    const slug = (input.companySlug ?? this.config.LOGIN_DEFAULT_COMPANY_SLUG ?? "").toLowerCase();
    const account = `${slug}|${input.email}`;
    const pair = `${account}|${clientAddressKey(client.ip)}`;
    // The pair first: attempts refused there must not count towards the account-wide ceiling.
    const fromHere = await this.pairLimiter.hit(pair);
    if (!fromHere.allowed) {
      if (fromHere.justBlocked) this.noteFailure("login_lockout", slug, input.email);
      throw loginLocked(fromHere.retryAfterSec);
    }
    const overall = await this.accountLimiter.hit(account);
    if (!overall.allowed) {
      if (overall.justBlocked) this.noteFailure("login_lockout", slug, input.email);
      throw loginLocked(overall.retryAfterSec);
    }

    const found = await this.findLogin(slug, input.email);

    const passwordOk = await this.passwords.verifyOrDecoy(found?.passwordHash ?? null, input.password);
    if (!found || !passwordOk || !found.active) {
      this.noteFailure("login_failure", slug, input.email, found);
      throw invalidCredentials();
    }
    // Second factor, only after the password was right. The attempt stays counted against the account until it passes.
    let totpStep: number | null = null;
    if (found.totpSecretEnc !== null) {
      const codes = await this.totpFailures.peek(account);
      if (!codes.allowed) throw loginLocked(codes.retryAfterSec);
      try {
        totpStep = this.verifyTotp(found.id, found.totpSecretEnc, input.totp, now);
      } catch (err) {
        if (input.totp) {
          await this.totpFailures.hit(account);
          this.noteFailure("login_failure", slug, input.email, found);
        }
        throw err;
      }
    }

    const issued = await this.db.runAsSystem(found.companyId, async (tx) => {
      const user = await this.loadUser(tx, found.id);
      if (!user || !user.active) return null;
      if (totpStep !== null) {
        // Replay guard: each time step is accepted once, even by two logins at the same moment.
        const rows = await tx.$queryRaw<Array<{ ok: boolean }>>`SELECT app_totp_consume_step(${user.id}::uuid, ${totpStep}::bigint) AS ok`;
        if (rows[0]?.ok !== true) return "replayed" as const;
      }
      const response = await this.issueSession(tx, found.companyId, user, randomUUID(), client, now);
      // Under SYSTEM the audit actor is NULL by RLS design; the person is the entity.
      await this.audit.record({ action: "LOGIN", entity: "user", entityId: user.id, after: { method: totpStep === null ? "password" : "password+totp" } });
      return response;
    });
    if (!issued) throw invalidCredentials();
    if (issued === "replayed") throw totpInvalid();
    await this.pairLimiter.reset(pair);
    return issued;
  }

  private findLogin(slug: string, email: string): Promise<LoginRow | null> {
    if (!slug) return Promise.resolve(null);
    return this.db.runPreSession(async (tx) => {
      const company = await tx.$queryRaw<Array<{ id: string | null }>>`SELECT app_company_by_slug(${slug}) AS id`;
      const companyId = company[0]?.id ?? null;
      if (!companyId) return null;
      const rows = await tx.$queryRaw<LoginRow[]>`SELECT * FROM app_login_lookup(${companyId}::uuid, ${email})`;
      return rows[0] ?? null;
    });
  }

  /**
   * SEC-24. Logs a refused sign-in and, when it names a real account, audits it. Never awaited, so the answer takes
   * the same time whether or not the account exists; an unknown email is only logged, so nobody can fill the
   * append-only table with made-up ones.
   */
  private noteFailure(event: "login_failure" | "login_lockout", slug: string, email: string, found?: LoginRow | null): void {
    const emailHash = createHmac("sha256", this.config.JWT_REFRESH_SECRET).update("log-email:v1:").update(email.toLowerCase()).digest("hex").slice(0, 16);
    this.log.warn({ event, emailHash, userId: found?.id });
    this.securityWrites = this.securityWrites
      .then(async () => {
        const user = found === undefined ? await this.findLogin(slug, email) : found;
        if (!user) return;
        await this.db.runAsSystem(user.companyId, () => this.audit.record({ action: "CREATE", entity: event, entityId: user.id }));
      })
      .catch((err: Error) => this.log.error({ msg: "could not audit a security event", event, name: err.name }));
  }

  /** The time step of a correct code. Throws otherwise; an enrolled factor is never skipped. */
  private verifyTotp(userId: string, envelope: string, code: string | undefined, now: Date): number {
    const key = this.config.TOTP_ENCRYPTION_KEY;
    const secret = key ? decryptTotpSecret(envelope, userId, key) : null;
    if (!secret) {
      // No key on this server, or a stored value this key cannot read.
      throw unauthorized("totp_not_supported", "Two-step sign-in is not available for this account. Ask an administrator.");
    }
    if (!code) throw unauthorized("totp_required", "Enter the code from your authenticator app.");
    const step = matchTotpStep(secret, code, now);
    if (step === null) throw totpInvalid();
    return step;
  }

  async refresh(refreshToken: string, client: ClientInfo, now: Date = new Date()): Promise<LoginResponse> {
    const tokenHash = hashRefreshToken(this.config.JWT_REFRESH_SECRET, refreshToken);
    const row = await this.lookupRefresh(tokenHash);
    const decision = decideRefresh(row, now);
    if (decision.action === "reject" || !row) throw refreshInvalid();
    if (decision.action === "reuse") {
      await this.revokeFamily(row.companyId, row.familyId, row.userId, now);
      throw refreshReused();
    }

    const outcome = await this.db.runAsSystem<RotateOutcome>(row.companyId, async (tx) => {
      // Compare-and-set: exactly one concurrent caller can retire this token.
      const retired = await tx.refreshToken.updateMany({
        where: { id: row.id, companyId: row.companyId, revokedAt: null, replacedById: null },
        data: { revokedAt: now },
      });
      if (retired.count !== 1) return { kind: "reuse", userId: row.userId };
      const user = await this.loadUser(tx, row.userId);
      if (!user || !user.active) return { kind: "invalid" };
      // SEC-23: the login's first token marks its start; past the maximum age the person signs in again.
      const first = await tx.refreshToken.findFirst({ where: { familyId: row.familyId, companyId: row.companyId }, orderBy: { createdAt: "asc" }, select: { createdAt: true } });
      const endsAt = sessionEnd(first?.createdAt ?? now, this.config.SESSION_MAX_DAYS);
      if (endsAt <= now) return { kind: "expired" };
      const response = await this.issueSession(tx, row.companyId, user, row.familyId, client, now, row.id, endsAt);
      return { kind: "ok", response };
    });

    if (outcome.kind === "ok") return outcome.response;
    // The old token is already retired and no other token of this login is live: nothing else to revoke.
    if (outcome.kind === "expired") throw refreshInvalid();
    // The rotation above committed nothing for these two outcomes, so the family is revoked in a fresh transaction.
    await this.revokeFamily(row.companyId, row.familyId, row.userId, now);
    throw outcome.kind === "reuse" ? refreshReused() : refreshInvalid();
  }

  /**
   * Ends one login (its whole refresh family) and cuts the user's access tokens (SEC-23). Access tokens carry no
   * login id, so the cut is per user: their other devices get one 401 `session_stale` and refresh. Always succeeds from the caller's view: it reveals nothing about the token. */
  async logout(refreshToken: string, now: Date = new Date()): Promise<void> {
    const row = await this.lookupRefresh(hashRefreshToken(this.config.JWT_REFRESH_SECRET, refreshToken));
    if (!row) return;
    await this.db.runAsSystem(row.companyId, async (tx) => {
      const ended = await tx.refreshToken.updateMany({ where: { familyId: row.familyId, companyId: row.companyId, revokedAt: null }, data: { revokedAt: now } });
      // Only when something was still live: a replayed dead token must not keep cutting the user's access tokens.
      if (ended.count === 0) return;
      await tx.$queryRaw`SELECT app_revoke_sessions(${row.userId}::uuid)`;
      await this.audit.record({ action: "DELETE", entity: "user_session", entityId: row.userId, after: { revoked: "logout" } });
      this.log.log({ event: "logout", userId: row.userId });
    });
  }

  /**
   * "Log out everywhere": revokes every refresh token of the caller and moves the access-token cut-off to now, so
   * every access token issued before this moment stops working at its next request.
   * Runs under SYSTEM (refresh_tokens is SYSTEM-only), so it re-checks the caller itself first.
   */
  async logoutEverywhere(principal: Principal, issuedAt: Date, now: Date = new Date()): Promise<void> {
    await this.db.runAsSystem(principal.companyId, async (tx) => {
      if (await this.validator.staleReason(principal, issuedAt)) {
        throw unauthorized("session_stale", "Sign in to continue.");
      }
      await tx.refreshToken.updateMany({ where: { userId: principal.userId, companyId: principal.companyId, revokedAt: null }, data: { revokedAt: now } });
      await tx.$queryRaw`SELECT app_revoke_sessions(${principal.userId}::uuid)`;
      await this.audit.record({ action: "UPDATE", entity: "user_sessions", entityId: principal.userId, after: { revoked: "all-sessions" } });
    });
  }

  private lookupRefresh(tokenHash: string) {
    return this.db.runPreSession(async (tx) => {
      const rows = await tx.$queryRaw<
        Array<{ id: string; companyId: string; userId: string; familyId: string; expiresAt: Date; revokedAt: Date | null; replacedById: string | null }>
      >`SELECT * FROM app_refresh_token_lookup(${tokenHash})`;
      return rows[0] ?? null;
    });
  }

  /** Reuse of a spent token: kill the family and every access token of that user issued so far. */
  private async revokeFamily(companyId: string, familyId: string, userId: string, now: Date): Promise<void> {
    await this.db.runAsSystem(companyId, async (tx) => {
      await tx.refreshToken.updateMany({ where: { familyId, companyId, revokedAt: null }, data: { revokedAt: now } });
      await tx.$queryRaw`SELECT app_revoke_sessions(${userId}::uuid)`;
      await this.audit.record({ action: "DELETE", entity: "refresh_reuse", entityId: userId, after: { revoked: "login-and-access-tokens" } });
      this.log.warn({ event: "refresh_reuse", userId });
    });
  }

  private async loadUser(tx: Tx, userId: string): Promise<UserRow | null> {
    const u = await tx.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: { id: true, name: true, email: true, role: true, active: true, cities: { select: { cityId: true } } },
    });
    return u ? { id: u.id, name: u.name, email: u.email, role: u.role, active: u.active, cityIds: u.cities.map((c) => c.cityId) } : null;
  }

  /** Writes the refresh token row (and links the one it replaces) and signs the access token. Runs under SYSTEM. */
  private async issueSession(
    tx: Tx,
    companyId: string,
    user: UserRow,
    familyId: string,
    client: ClientInfo,
    now: Date,
    replacesId?: string,
    loginEndsAt: Date = sessionEnd(now, this.config.SESSION_MAX_DAYS),
  ): Promise<LoginResponse> {
    const refreshToken = generateRefreshToken();
    const refreshExpiresAt = refreshExpiry(now, this.config.JWT_REFRESH_TTL_DAYS, loginEndsAt);
    const created = await tx.refreshToken.create({
      data: {
        companyId,
        userId: user.id,
        familyId,
        tokenHash: hashRefreshToken(this.config.JWT_REFRESH_SECRET, refreshToken),
        expiresAt: refreshExpiresAt,
        userAgent: client.userAgent?.slice(0, 300) ?? null,
        createdAt: now,
      },
      select: { id: true },
    });
    if (replacesId) {
      await tx.refreshToken.update({ where: { id: replacesId }, data: { replacedById: created.id }, select: { id: true } });
    }
    const principal: Principal = { userId: user.id, companyId, role: user.role, cityIds: user.cityIds };
    // Stamped with the DATABASE clock, the one app_revoke_sessions() uses for the cut-off. With our own clock a few milliseconds ahead, a
    // token issued just before a revocation would look newer than the cut-off and keep working until it expires.
    const clock = await tx.$queryRaw<Array<{ at: Date }>>`SELECT date_trunc('milliseconds', clock_timestamp()) AS at`;
    const access = await this.tokens.sign(principal, clock[0]!.at);
    const session: Session = {
      user: { id: user.id, companyId, name: user.name, email: user.email, role: user.role, cityIds: principal.cityIds as string[] },
      allCities: user.role === "ADMIN",
      expiresAt: access.expiresAt.toISOString(),
    };
    return {
      accessToken: access.token,
      accessExpiresAt: access.expiresAt.toISOString(),
      refreshToken,
      refreshExpiresAt: refreshExpiresAt.toISOString(),
      session,
    };
  }
}
