import { PHOTO_MAX_BYTES, PHOTO_MAX_PER_JOB, PHOTO_MIME_TYPES, type PhotoMimeType } from "@dispatchly/shared";

export const PHOTO_ACCEPT = PHOTO_MIME_TYPES.join(",");
/** What the person is told before they pick a file. */
export const PHOTO_LIMITS_TEXT = `JPEG, PNG, WebP or HEIC, up to ${PHOTO_MAX_BYTES / 1_048_576} MB. Up to ${PHOTO_MAX_PER_JOB} photos a job.`;

export const formatBytes = (n: number) => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** Some phones leave the type empty for HEIC; fall back to the extension. */
export function mimeOf(file: Pick<File, "type" | "name">): string {
  if (file.type) return file.type;
  const ext = file.name.toLowerCase().split(".").pop();
  return ext === "heic" || ext === "heif" ? "image/heic" : ext === "jpg" || ext === "jpeg" ? "image/jpeg" : ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "";
}

export type PhotoCheck = { ok: true; mimeType: PhotoMimeType } | { ok: false; message: string };

/** The same rules the API enforces, checked first so a wrong file fails on the phone, not after an upload. */
export function checkPhoto(file: Pick<File, "type" | "name" | "size">, alreadyOnJob: number): PhotoCheck {
  const mime = mimeOf(file);
  if (!(PHOTO_MIME_TYPES as readonly string[]).includes(mime)) return { ok: false, message: `“${file.name}” isn’t a photo type we accept. Use JPEG, PNG, WebP or HEIC.` };
  if (file.size < 1) return { ok: false, message: `“${file.name}” is empty.` };
  if (file.size > PHOTO_MAX_BYTES) return { ok: false, message: `“${file.name}” is ${formatBytes(file.size)}. Photos can be up to ${PHOTO_MAX_BYTES / 1_048_576} MB.` };
  if (alreadyOnJob >= PHOTO_MAX_PER_JOB) return { ok: false, message: `This job already has ${PHOTO_MAX_PER_JOB} photos, the most it can hold.` };
  return { ok: true, mimeType: mime as PhotoMimeType };
}
