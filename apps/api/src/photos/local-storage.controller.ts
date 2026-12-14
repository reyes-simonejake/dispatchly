import { Controller, Get, Inject, Param, Put, Req, Res } from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import type { Request, Response } from "express";
import { Public } from "../auth/decorators.js";
import { ProblemException } from "../common/problem-details.js";
import { RateLimit } from "../common/rate-limit.guard.js";
import { LocalStorage } from "./local-storage.js";
import { verifyLocalToken } from "./photo-rules.js";
import { STORAGE_PORT, STORAGE_SIGNING_SECRET, type StoragePort } from "./storage.port.js";

const gone = () => new ProblemException({ type: "about:blank", title: "Not Found", status: 404, detail: "This link is not valid or has expired.", code: "not_found" });
const alreadyUploaded = () =>
  new ProblemException({ type: "about:blank", title: "Conflict", status: 409, detail: "A file was already uploaded for this photo; it cannot be replaced.", code: "photo_already_uploaded" });
const CONTENT_TYPE_BY_EXT: Record<string, string> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp", heic: "image/heic" };

/**
 * The signed upload and download URLs of the LOCAL photo store (development and demos). The token is the credential: it carries one key, one
 * operation and an expiry, and is signed with a server secret, so nothing in it can be changed. Not documented in OpenAPI (it is the
 * adapter's own plumbing; a hosted bucket has its own URLs). Present only while the active driver is the local store.
 */
@ApiExcludeController()
@Public()
@Controller("storage/local")
export class LocalStorageController {
  constructor(
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    @Inject(STORAGE_SIGNING_SECRET) private readonly secret: string,
  ) {}

  private local(): LocalStorage {
    if (!(this.storage instanceof LocalStorage)) throw gone();
    return this.storage;
  }

  @RateLimit({ limit: 60, windowSec: 60, onDown: "closed" })
  @Put(":token")
  async put(@Param("token") token: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    const store = this.local();
    const claims = verifyLocalToken(token, this.secret, Date.now());
    if (!claims || claims.op !== "put") throw gone();
    const type = (req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
    if (type !== claims.ct) throw new ProblemException({ type: "about:blank", title: "Unsupported Media Type", status: 415, detail: "Send the file with the content type from the upload ticket.", code: "photo_type_not_allowed" });
    const declared = Number(req.headers["content-length"] ?? Number.NaN);
    if (!Number.isFinite(declared) || declared < 1 || declared > claims.max) {
      throw new ProblemException({ type: "about:blank", title: "Content Too Large", status: 413, detail: "The file is empty or larger than announced.", code: "photo_too_large" });
    }
    if (await store.stat(claims.key)) throw alreadyUploaded(); // cheap early refusal; writeStream enforces it atomically
    const written = await store.writeStream(claims.key, req, claims.max);
    if (written === "exists") throw alreadyUploaded();
    if (written === "too_large") throw new ProblemException({ type: "about:blank", title: "Content Too Large", status: 413, detail: "The file is larger than announced.", code: "photo_too_large" });
    res.status(204).end();
  }

  @RateLimit({ limit: 120, windowSec: 60, onDown: "closed" })
  @Get(":token")
  async get(@Param("token") token: string, @Res() res: Response): Promise<void> {
    const store = this.local();
    const claims = verifyLocalToken(token, this.secret, Date.now());
    if (!claims || claims.op !== "get") throw gone();
    let handle;
    try {
      handle = await store.openRead(claims.key);
    } catch {
      throw gone();
    }
    const ext = claims.key.slice(claims.key.lastIndexOf(".") + 1);
    res.status(200);
    res.setHeader("content-type", CONTENT_TYPE_BY_EXT[ext] ?? "application/octet-stream");
    res.setHeader("cache-control", "private, no-store");
    res.setHeader("content-disposition", "inline");
    const stream = handle.createReadStream();
    stream.on("error", () => res.destroy());
    stream.pipe(res);
  }
}
