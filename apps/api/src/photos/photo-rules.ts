import { createHmac, timingSafeEqual } from "node:crypto";
import { PHOTO_MAX_BYTES, PHOTO_MIME_TYPES, PHOTO_URL_TTL_SEC, type PhotoMimeType } from "@dispatchly/shared";

const EXT: Readonly<Record<PhotoMimeType, string>> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic" };

export function isAllowedMime(mime: string): mime is PhotoMimeType {
  return (PHOTO_MIME_TYPES as readonly string[]).includes(mime);
}

/**
 * Pure. The ONE storage key a photo can have: jobs/<companyId>/<jobId>/<photoId>.<ext> (the database CHECK pins the same shape).
 * Built only from ids the server holds, never from client text. Throws on anything that is not a plain uuid, so a bad id can never
 * smuggle a path segment in.
 */
export function storageKeyFor(companyId: string, jobId: string, photoId: string, mime: PhotoMimeType): string {
  for (const part of [companyId, jobId, photoId]) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(part)) throw new Error("storage key part is not a uuid");
  }
  return `jobs/${companyId}/${jobId}/${photoId}.${EXT[mime]}`;
}

/** Pure. Is this exactly a key the server could have built (no traversal, no prefix, no other tenant)? */
export function isWellFormedKey(key: string): boolean {
  return /^jobs\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(jpg|png|webp|heic)$/.test(key);
}

/** Pure. A URL lifetime in seconds: whatever was asked, never above 5 minutes, never below 1 second. */
export function clampUrlTtl(requestedSec: number = PHOTO_URL_TTL_SEC): number {
  if (!Number.isFinite(requestedSec)) return PHOTO_URL_TTL_SEC;
  return Math.max(1, Math.min(PHOTO_URL_TTL_SEC, Math.floor(requestedSec)));
}

/** Pure. Why an upload request is refused, or null. */
export function uploadProblem(mime: string, sizeBytes: number): "photo_type_not_allowed" | "photo_too_large" | null {
  if (!isAllowedMime(mime)) return "photo_type_not_allowed";
  if (!Number.isInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > PHOTO_MAX_BYTES) return "photo_too_large";
  return null;
}

/**
 * Pure. What the first bytes of a file say it is. The Content-Type header is client-supplied, so READY is only set after this agrees
 * with the type that was declared. Returns null for anything that is not one of the four allowed image formats.
 */
export function sniffImageMime(head: Uint8Array): PhotoMimeType | null {
  const at = (i: number) => head[i] ?? -1;
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return "image/jpeg";
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47 && at(4) === 0x0d && at(5) === 0x0a && at(6) === 0x1a && at(7) === 0x0a) return "image/png";
  const ascii = (from: number, len: number) => String.fromCharCode(...Array.from({ length: len }, (_, i) => at(from + i)));
  if (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") return "image/webp";
  if (ascii(4, 4) === "ftyp" && ["heic", "heix", "hevc", "hevx", "mif1", "msf1", "heim", "heis"].includes(ascii(8, 4))) return "image/heic";
  return null;
}

/** What a signed local URL says. The signature binds all of it, so none of it can be changed by the client. */
export interface LocalTokenClaims {
  op: "put" | "get";
  key: string;
  /** Expiry, seconds since the epoch. */
  exp: number;
  /** Upload only: the largest body accepted. */
  max: number;
  /** Upload only: the one content type accepted. */
  ct: string;
}

const b64u = (b: Buffer) => b.toString("base64url");

/** Pure (given the secret). A tamper-proof token for one operation on one key. */
export function signLocalToken(claims: LocalTokenClaims, secret: string): string {
  const body = b64u(Buffer.from(JSON.stringify([claims.op, claims.key, claims.exp, claims.max, claims.ct])));
  const sig = b64u(createHmac("sha256", secret).update(body).digest());
  return `${body}.${sig}`;
}

/** Pure. The claims when the token is genuine and not expired; null otherwise (never says which). */
export function verifyLocalToken(token: string, secret: string, nowMs: number): LocalTokenClaims | null {
  const [body, sig, extra] = token.split(".");
  if (!body || !sig || extra !== undefined) return null;
  const expected = createHmac("sha256", secret).update(body).digest();
  let given: Buffer;
  try {
    given = Buffer.from(sig, "base64url");
  } catch {
    return null;
  }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const [op, key, exp, max, ct] = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as [unknown, unknown, unknown, unknown, unknown];
    if ((op !== "put" && op !== "get") || typeof key !== "string" || typeof exp !== "number" || typeof max !== "number" || typeof ct !== "string") return null;
    if (!isWellFormedKey(key) || exp * 1000 <= nowMs) return null;
    return { op, key, exp, max, ct };
  } catch {
    return null;
  }
}
