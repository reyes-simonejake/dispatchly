/**
 * TOTP (RFC 6238: HMAC-SHA1, 30 second steps, 6 digits) and the at-rest envelope of its secret. Pure functions.
 * The key lives only in the API (env TOTP_ENCRYPTION_KEY): Postgres stores the envelope and never sees the key, so a
 * database dump alone does not reveal any secret. Nothing here logs or puts a secret or code in an error.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const TOTP_STEP_SECONDS = 30;
const DIGITS = 6;
/** Accept the previous, current and next step (clock drift of the phone). */
const WINDOW = 1;

/** Unpadded upper-case base32 of at least 128 bits (RFC 4226 minimum); 32 characters (160 bits) is recommended. */
const SECRET_SHAPE = /^[A-Z2-7]{26,104}$/;
const ENVELOPE = /^v1:([A-Za-z0-9_-]{16}):([A-Za-z0-9_-]{22}):([A-Za-z0-9_-]{1,256})$/;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export const isTotpSecret = (secret: string): boolean => SECRET_SHAPE.test(secret);

/** Binds a ciphertext to its user, so an envelope copied onto another account does not decrypt. */
const aad = (userId: string) => Buffer.from(`totp:v1:${userId.toLowerCase()}`);

/** The only way a secret should be turned into users.totpSecretEnc: `v1:<iv>:<tag>:<ciphertext>` (base64url). */
export function encryptTotpSecret(secret: string, userId: string, keyBase64: string): string {
  if (!isTotpSecret(secret)) throw new Error("TOTP secret must be unpadded upper-case base32, at least 26 characters");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(keyBase64, "base64"), iv);
  cipher.setAAD(aad(userId));
  const body = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), body.toString("base64url")].join(":");
}

/** The base32 secret, or null for anything else: wrong format, wrong key, tampered, or another user's envelope. */
export function decryptTotpSecret(envelope: string, userId: string, keyBase64: string): string | null {
  const parts = ENVELOPE.exec(envelope);
  if (!parts) return null;
  const [iv, tag, body] = parts.slice(1).map((p) => Buffer.from(p, "base64url")) as [Buffer, Buffer, Buffer];
  try {
    const decipher = createDecipheriv("aes-256-gcm", Buffer.from(keyBase64, "base64"), iv, { authTagLength: 16 });
    decipher.setAAD(aad(userId));
    decipher.setAuthTag(tag);
    const secret = Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
    return isTotpSecret(secret) ? secret : null;
  } catch {
    return null;
  }
}

function base32Decode(secret: string): Buffer {
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of secret) {
    value = ((value << 5) | ALPHABET.indexOf(ch)) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >> bits) & 0xff);
    }
  }
  return Buffer.from(out);
}

export function totpCode(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const binary = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** DIGITS).padStart(DIGITS, "0");
}

export const totpStep = (now: Date): number => Math.floor(now.getTime() / 1000 / TOTP_STEP_SECONDS);

/** The time step the code belongs to, or null. The caller must still consume the step (replay guard). */
export function matchTotpStep(secret: string, code: string, now: Date): number | null {
  const given = Buffer.from(code);
  const current = totpStep(now);
  let matched: number | null = null;
  for (let step = current - WINDOW; step <= current + WINDOW; step++) {
    const expected = Buffer.from(totpCode(secret, step));
    if (given.length === expected.length && timingSafeEqual(given, expected)) matched = step;
  }
  return matched;
}
