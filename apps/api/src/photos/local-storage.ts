import { randomBytes } from "node:crypto";
import { link, mkdir, open, stat, unlink } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { isWellFormedKey, signLocalToken, type LocalTokenClaims } from "./photo-rules.js";
import type { SignedRequest, StoragePort } from "./storage.port.js";

export const LOCAL_STORAGE_ROUTE = "/storage/local";

/**
 * Development and demo store: files in a directory, signed URLs served by this API (StorageController). Not for production: a real deployment
 * plugs an S3-compatible adapter into STORAGE_PORT (see apps/api/README.md, "Photo storage").
 * The signing secret comes from the environment (or is generated at boot for one run), never from source.
 */
export class LocalStorage implements StoragePort {
  private readonly root: string;

  constructor(
    rootDir: string,
    private readonly secret: string,
    private readonly now: () => number = Date.now,
  ) {
    this.root = resolve(rootDir);
  }

  /** The file path for a key; refuses anything that is not a well-formed key or would leave the root. */
  pathOf(key: string): string {
    if (!isWellFormedKey(key)) throw new Error("invalid storage key");
    const p = resolve(join(this.root, key));
    if (!p.startsWith(this.root + sep)) throw new Error("invalid storage key");
    return p;
  }

  private sign(claims: LocalTokenClaims): string {
    return `${LOCAL_STORAGE_ROUTE}/${signLocalToken(claims, this.secret)}`;
  }

  async signUpload(req: { key: string; contentType: string; maxBytes: number; expiresInSec: number }): Promise<SignedRequest> {
    this.pathOf(req.key);
    const exp = Math.floor(this.now() / 1000) + req.expiresInSec;
    return {
      method: "PUT",
      url: this.sign({ op: "put", key: req.key, exp, max: req.maxBytes, ct: req.contentType }),
      headers: { "content-type": req.contentType },
      expiresAt: new Date(exp * 1000),
    };
  }

  async signDownload(req: { key: string; expiresInSec: number }): Promise<SignedRequest> {
    this.pathOf(req.key);
    const exp = Math.floor(this.now() / 1000) + req.expiresInSec;
    return { method: "GET", url: this.sign({ op: "get", key: req.key, exp, max: 0, ct: "" }), headers: {}, expiresAt: new Date(exp * 1000) };
  }

  async stat(key: string): Promise<{ sizeBytes: number } | null> {
    try {
      return { sizeBytes: (await stat(this.pathOf(key))).size };
    } catch {
      return null;
    }
  }

  async readHead(key: string, bytes: number): Promise<Uint8Array | null> {
    let handle;
    try {
      handle = await open(this.pathOf(key), "r");
      const buf = Buffer.alloc(bytes);
      const { bytesRead } = await handle.read(buf, 0, bytes, 0);
      return buf.subarray(0, bytesRead);
    } catch {
      return null;
    } finally {
      await handle?.close();
    }
  }

  async remove(key: string): Promise<void> {
    await unlink(this.pathOf(key)).catch(() => undefined);
  }

  /**
   * Used by the upload route: writes the stream to a temp file, then moves it into place only if it stayed within `max` bytes.
   * WRITE-ONCE (SEC-29): the final step is a hard link, which fails when the key already holds a file, so a second PUT with the same ticket
   * can never replace bytes that were already checked at confirm. A file removed by a failed confirm frees the key for a new attempt.
   */
  async writeStream(key: string, body: AsyncIterable<Buffer | Uint8Array>, max: number): Promise<{ sizeBytes: number } | "too_large" | "exists"> {
    const target = this.pathOf(key);
    await mkdir(dirname(target), { recursive: true });
    const tmp = `${target}.${randomBytes(6).toString("hex")}.part`;
    const handle = await open(tmp, "wx", 0o600);
    let size = 0;
    try {
      for await (const chunk of body) {
        size += chunk.length;
        if (size > max) {
          await handle.close();
          await unlink(tmp).catch(() => undefined);
          return "too_large";
        }
        await handle.write(chunk);
      }
      await handle.close();
      try {
        await link(tmp, target);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "EEXIST") return "exists";
        throw err;
      } finally {
        await unlink(tmp).catch(() => undefined);
      }
      return { sizeBytes: size };
    } catch (err) {
      await handle.close().catch(() => undefined);
      await unlink(tmp).catch(() => undefined);
      throw err;
    }
  }

  /** Used by the download route. */
  openRead(key: string): Promise<import("node:fs/promises").FileHandle> {
    return open(this.pathOf(key), "r");
  }
}
