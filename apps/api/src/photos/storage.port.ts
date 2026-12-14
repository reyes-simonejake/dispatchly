/**
 * Where photo bytes live. The API never touches a file except through this port, so the local development store can be swapped for any
 * S3-compatible bucket (Cloudflare R2 free tier, Backblaze B2, Supabase Storage, MinIO) by writing one adapter and changing one provider.
 *
 * Contract every adapter MUST keep (security review points):
 *  - signUpload / signDownload sign exactly ONE key, never a prefix or wildcard, and expire in at most 5 minutes (use clampUrlTtl).
 *  - signUpload binds the content type and a maximum length, so the storage itself (not only this API) refuses a bigger or different file.
 *  - the bucket is private and not listable; URLs are never stored or logged.
 *  - a signed upload is WRITE-ONCE: it must never overwrite an object that already exists (local: exclusive hard link; S3: a conditional
 *    PUT with `If-None-Match: *`). Otherwise the bytes could be swapped after confirm checked them (SEC-29).
 *  - stat / readHead read what is really stored, so the API can compare it with what was declared before it marks a photo READY.
 */
export interface StoragePort {
  signUpload(req: { key: string; contentType: string; maxBytes: number; expiresInSec: number }): Promise<SignedRequest>;
  signDownload(req: { key: string; expiresInSec: number }): Promise<SignedRequest>;
  /** Size of the stored object, or null when there is none. */
  stat(key: string): Promise<{ sizeBytes: number } | null>;
  /** The first `bytes` bytes of the stored object (to sniff the real type), or null when there is none. */
  readHead(key: string, bytes: number): Promise<Uint8Array | null>;
  /** Removes an object (an upload that failed the check). Not an error when it is already gone. */
  remove(key: string): Promise<void>;
}

export interface SignedRequest {
  method: "PUT" | "GET";
  /** Absolute, or relative to the API origin for the local adapter. */
  url: string;
  headers: Record<string, string>;
  expiresAt: Date;
}

export const STORAGE_PORT = Symbol("STORAGE_PORT");

/** The HMAC key of the signed local URLs: STORAGE_SIGNING_SECRET, or a random one for this process. */
export const STORAGE_SIGNING_SECRET = Symbol("STORAGE_SIGNING_SECRET");
