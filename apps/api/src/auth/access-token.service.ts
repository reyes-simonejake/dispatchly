import { Inject, Injectable } from "@nestjs/common";
import { errors as joseErrors, jwtVerify, SignJWT } from "jose";
import { APP_CONFIG, type AppConfig } from "../config/config.module.js";
import { AccessTokenClaims, type Principal } from "./principal.js";

const ALG = "HS256";

export class InvalidTokenError extends Error {
  constructor(readonly reason: "expired" | "invalid") {
    super(reason === "expired" ? "Access token expired" : "Access token invalid");
  }
}

/**
 * Signs and verifies short-lived access tokens (HS256, fixed algorithm, issuer + audience checked, exp required).
 * The claims are re-checked against the database on every request (PrincipalValidator, SEC-10).
 * Phase 2 adds login, refresh-token rotation and revocation on top of this.
 */
@Injectable()
export class AccessTokenService {
  private readonly key: Uint8Array;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    this.key = new TextEncoder().encode(config.JWT_ACCESS_SECRET);
  }

  async sign(principal: Principal, now: Date = new Date()): Promise<{ token: string; expiresAt: Date }> {
    const iat = Math.floor(now.getTime() / 1000);
    const exp = iat + this.config.JWT_ACCESS_TTL_SECONDS;
    const claims: Omit<AccessTokenClaims, "sub"> = { cid: principal.companyId, role: principal.role, cities: [...principal.cityIds] };
    // `iatMs`: `iat` has whole seconds, too coarse against the millisecond session cut-off (a token issued just
    // after a logout would look older than it).
    const token = await new SignJWT({ ...claims, iatMs: now.getTime() })
      .setProtectedHeader({ alg: ALG, typ: "JWT" })
      .setSubject(principal.userId)
      .setIssuer(this.config.JWT_ISSUER)
      .setAudience(this.config.JWT_AUDIENCE)
      .setIssuedAt(iat)
      .setExpirationTime(exp)
      .sign(this.key);
    return { token, expiresAt: new Date(exp * 1000) };
  }

  async verify(token: string): Promise<{ principal: Principal; issuedAt: Date; expiresAt: Date }> {
    let payload: Record<string, unknown>;
    try {
      ({ payload } = await jwtVerify(token, this.key, {
        algorithms: [ALG],
        issuer: this.config.JWT_ISSUER,
        audience: this.config.JWT_AUDIENCE,
        requiredClaims: ["exp", "iat", "sub"],
        clockTolerance: 5,
      }));
    } catch (err) {
      throw new InvalidTokenError(err instanceof joseErrors.JWTExpired ? "expired" : "invalid");
    }
    const claims = AccessTokenClaims.safeParse(payload);
    if (!claims.success) throw new InvalidTokenError("invalid");
    const c = claims.data;
    return {
      principal: { userId: c.sub, companyId: c.cid, role: c.role, cityIds: c.cities },
      issuedAt: new Date(typeof payload.iatMs === "number" && Math.floor(payload.iatMs / 1000) === payload.iat ? payload.iatMs : Number(payload.iat) * 1000),
      expiresAt: new Date(Number(payload.exp) * 1000),
    };
  }
}
