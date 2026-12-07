import type { Request } from "express";
import type { Principal } from "./principal.js";

/** Express request after JwtAuthGuard. `principal` is set ONLY by the guard from a verified token. */
export interface AuthenticatedRequest extends Request {
  principal?: Principal;
  tokenIssuedAt?: Date;
  tokenExpiresAt?: Date;
}
