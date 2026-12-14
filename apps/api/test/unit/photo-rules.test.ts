import { describe, expect, it } from "vitest";
import { clampUrlTtl, isWellFormedKey, signLocalToken, sniffImageMime, storageKeyFor, uploadProblem, verifyLocalToken } from "../../src/photos/photo-rules.js";

const co = "0a000000-0000-4000-8000-000000000001";
const job = "0b000000-0000-4000-8000-000000000002";
const photo = "0c000000-0000-4000-8000-000000000003";
const SECRET = "x".repeat(8) + "k3y-" + "q".repeat(24);

describe("storage key", () => {
  it("is jobs/<company>/<job>/<photo>.<ext> from the mime type", () => {
    expect(storageKeyFor(co, job, photo, "image/jpeg")).toBe(`jobs/${co}/${job}/${photo}.jpg`);
    expect(storageKeyFor(co, job, photo, "image/heic")).toBe(`jobs/${co}/${job}/${photo}.heic`);
  });
  it("refuses a part that is not a uuid (no traversal can be smuggled in)", () => {
    expect(() => storageKeyFor(co, "../other", photo, "image/png")).toThrow();
    expect(() => storageKeyFor(co, `${job}/..`, photo, "image/png")).toThrow();
  });
  it("recognises only well-formed keys", () => {
    expect(isWellFormedKey(`jobs/${co}/${job}/${photo}.webp`)).toBe(true);
    for (const bad of [`jobs/${co}/${job}/${photo}.exe`, `jobs/${co}/${job}/../${photo}.jpg`, `jobs/${co}/${photo}.jpg`, `/jobs/${co}/${job}/${photo}.jpg`, `jobs/${co}/${job}/${photo}.jpg/x`]) {
      expect(isWellFormedKey(bad), bad).toBe(false);
    }
  });
});

describe("limits", () => {
  it("a signed URL lasts at most 5 minutes", () => {
    expect(clampUrlTtl()).toBe(300);
    expect(clampUrlTtl(3600)).toBe(300);
    expect(clampUrlTtl(60)).toBe(60);
    expect(clampUrlTtl(0)).toBe(1);
    expect(clampUrlTtl(Number.NaN)).toBe(300);
  });
  it("enforces the allow-list and 1 byte to 10 MiB", () => {
    expect(uploadProblem("image/png", 1)).toBeNull();
    expect(uploadProblem("image/png", 10_485_760)).toBeNull();
    expect(uploadProblem("image/png", 10_485_761)).toBe("photo_too_large");
    expect(uploadProblem("image/png", 0)).toBe("photo_too_large");
    expect(uploadProblem("image/png", 1.5)).toBe("photo_too_large");
    for (const m of ["image/svg+xml", "text/html", "application/pdf", "image/gif", ""]) expect(uploadProblem(m, 10)).toBe("photo_type_not_allowed");
  });
});

describe("sniffImageMime (the Content-Type header is client-supplied)", () => {
  const bytes = (...b: number[]) => Uint8Array.from(b);
  const ascii = (s: string) => Uint8Array.from([...s].map((ch) => ch.charCodeAt(0)));
  it("knows the four formats", () => {
    expect(sniffImageMime(bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0))).toBe("image/jpeg");
    expect(sniffImageMime(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0))).toBe("image/png");
    expect(sniffImageMime(Uint8Array.from([...ascii("RIFF"), 1, 2, 3, 4, ...ascii("WEBP")]))).toBe("image/webp");
    expect(sniffImageMime(Uint8Array.from([0, 0, 0, 24, ...ascii("ftypheic")]))).toBe("image/heic");
  });
  it("refuses scripts, svg, gif, pdf and empty", () => {
    for (const s of ["<svg xmlns=", "<script>alert(1)", "GIF89a....", "%PDF-1.7...", "MZ......"]) expect(sniffImageMime(ascii(s))).toBeNull();
    expect(sniffImageMime(new Uint8Array())).toBeNull();
  });
  it("a RIFF file that is not WebP (e.g. WAV) is refused", () => {
    expect(sniffImageMime(Uint8Array.from([...ascii("RIFF"), 1, 2, 3, 4, ...ascii("WAVE")]))).toBeNull();
  });
});

describe("local signed tokens", () => {
  const key = `jobs/${co}/${job}/${photo}.jpg`;
  const claims = { op: "put" as const, key, exp: 2_000_000_000, max: 1000, ct: "image/jpeg" };
  const now = 1_999_999_000_000;
  it("round-trips and binds op, key, size and type", () => {
    expect(verifyLocalToken(signLocalToken(claims, SECRET), SECRET, now)).toEqual(claims);
  });
  it("expires", () => {
    expect(verifyLocalToken(signLocalToken(claims, SECRET), SECRET, 2_000_000_001_000)).toBeNull();
  });
  it("rejects another secret and any tampering with the payload or signature", () => {
    const token = signLocalToken(claims, SECRET);
    expect(verifyLocalToken(token, `${SECRET}x`, now)).toBeNull();
    const [body, sig] = token.split(".") as [string, string];
    const forged = Buffer.from(JSON.stringify(["put", key.replace(photo, "0d000000-0000-4000-8000-000000000009"), claims.exp, claims.max, claims.ct])).toString("base64url");
    expect(verifyLocalToken(`${forged}.${sig}`, SECRET, now)).toBeNull();
    expect(verifyLocalToken(`${body}.${sig.slice(0, -2)}AA`, SECRET, now)).toBeNull();
    expect(verifyLocalToken(`${body}.${sig}.extra`, SECRET, now)).toBeNull();
    expect(verifyLocalToken("garbage", SECRET, now)).toBeNull();
    expect(verifyLocalToken("", SECRET, now)).toBeNull();
  });
  it("never accepts a signed key that is not well formed", () => {
    expect(verifyLocalToken(signLocalToken({ ...claims, key: "../../etc/passwd" }, SECRET), SECRET, now)).toBeNull();
  });
});
