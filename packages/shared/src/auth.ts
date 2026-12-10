import { z } from "zod";
import { IsoDateTime } from "./common.js";
import { Session } from "./entities.js";

/**
 * Owner: backend. An opaque refresh token as the client holds it (url-safe, 43 chars from 32 random bytes).
 * Length is bounded so a hostile client cannot make the server hash megabytes.
 */
export const RefreshTokenValue = z.string().min(32).max(128).regex(/^[A-Za-z0-9_-]+$/, "Invalid token.");

/** Owner: backend. Body of `POST /auth/refresh` and `POST /auth/logout`. */
export const RefreshInput = z.object({ refreshToken: RefreshTokenValue });
export type RefreshInput = z.infer<typeof RefreshInput>;

/**
 * Owner: backend. The token pair. The access token is a short-lived bearer (10 minutes by default). The refresh
 * token is single-use: every refresh returns a NEW one and the old one stops working. Reusing an old one revokes
 * the whole login (all its descendants) and the client must sign in again.
 */
export const AuthTokens = z.object({
  accessToken: z.string().min(20).max(4096),
  accessExpiresAt: IsoDateTime,
  refreshToken: RefreshTokenValue,
  refreshExpiresAt: IsoDateTime,
});
export type AuthTokens = z.infer<typeof AuthTokens>;

/** Owner: backend. Response of `POST /auth/login` and `POST /auth/refresh`. */
export const LoginResponse = AuthTokens.extend({ session: Session });
export type LoginResponse = z.infer<typeof LoginResponse>;

/**
 * Owner: backend. Stable `code` values the auth endpoints put in the problem body.
 * 401 `invalid_credentials` is the ONLY answer for an unknown company, unknown user, wrong password, inactive
 * user or unusable hash, so a caller cannot probe which accounts exist. The `totp_*` codes are only ever sent after
 * the password was correct.
 */
export const AuthErrorCode = z.enum([
  "invalid_credentials",
  "totp_not_supported",
  "totp_required",
  "totp_invalid",
  "refresh_invalid",
  "refresh_reused",
  "too_many_requests",
]);
export type AuthErrorCode = z.infer<typeof AuthErrorCode>;
