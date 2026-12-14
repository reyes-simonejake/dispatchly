import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import type { CreatePhotoInput, JobPhoto, PhotoDownloadUrl, PhotoUploadTicket } from "@dispatchly/shared";
import { PHOTO_URL_TTL_SEC } from "@dispatchly/shared";
import type { Principal } from "../auth/principal.js";
import { tooManyRequests } from "../common/rate-limit.guard.js";
import { ProblemException } from "../common/problem-details.js";
import { AuditService } from "../db/audit.service.js";
import { DbContextService } from "../db/db-context.service.js";
import { toJobPhoto } from "../jobs/job-mapper.js";
import { RateLimitService, type SharedLimiter } from "../ratelimit/rate-limit.service.js";
import { clampUrlTtl, sniffImageMime, storageKeyFor, uploadProblem } from "./photo-rules.js";
import { STORAGE_PORT, type StoragePort } from "./storage.port.js";

const problem = (status: number, title: string, code: string, detail: string) => new ProblemException({ type: "about:blank", title, status, detail, code });
const notFound = () => problem(404, "Not Found", "not_found", "The photo does not exist or you cannot access it.");

const PHOTO_COLUMNS = { id: true, kind: true, status: true, mimeType: true, sizeBytes: true, caption: true, takenAt: true, createdAt: true, uploadedById: true } as const;

/**
 * Job photos. The database holds metadata only; bytes live behind StoragePort. Rules this class keeps:
 *  - the storage key is built here from ids the server holds (jobs/<companyId>/<jobId>/<photoId>.<ext>); a client key is never read;
 *  - a signed URL is issued only AFTER the photo row was read (or inserted) as the caller, so RLS decides who gets one: managers of the city,
 *    crew assigned to the job, nobody else; one key, at most 5 minutes;
 *  - type (allow-list) and size (1 B to 10 MiB) are checked here, in the database CHECK and again on the stored bytes before READY.
 * URLs are never stored or logged.
 */
@Injectable()
export class PhotosService {
  private readonly urlsPerUser: SharedLimiter;

  constructor(
    private readonly db: DbContextService,
    private readonly audit: AuditService,
    @Inject(STORAGE_PORT) private readonly storage: StoragePort,
    limits: RateLimitService,
  ) {
    this.urlsPerUser = limits.limiter("photo-url:user", 120, 3600);
  }

  private async throttle(principal: Principal): Promise<void> {
    const r = await this.urlsPerUser.hit(principal.userId);
    if (!r.allowed) throw tooManyRequests(r.retryAfterSec);
  }

  async list(jobId: string, principal: Principal): Promise<JobPhoto[]> {
    const tx = this.db.tx;
    const job = await tx.job.findFirst({ where: { id: jobId, deletedAt: null }, select: { id: true } });
    if (!job) throw notFound();
    const rows = await tx.jobPhoto.findMany({ where: { jobId, deletedAt: null }, select: PHOTO_COLUMNS, orderBy: { createdAt: "asc" } });
    return rows.map((r) => toJobPhoto(r, principal.userId));
  }

  /** Announces one photo: inserts the PENDING row as the caller, then signs ONE upload URL for it. */
  async create(jobId: string, input: CreatePhotoInput, principal: Principal): Promise<PhotoUploadTicket> {
    const bad = uploadProblem(input.mimeType, input.sizeBytes);
    if (bad) throw problem(422, "Unprocessable Content", bad, bad === "photo_type_not_allowed" ? "Send a JPEG, PNG, WebP or HEIC photo." : "Photos must be between 1 byte and 10 MB.");
    await this.throttle(principal);
    const tx = this.db.tx;
    const job = await tx.job.findFirst({ where: { id: jobId, deletedAt: null }, select: { id: true, companyId: true, cityId: true, status: true } });
    if (!job) throw notFound();
    if (job.status === "CANCELLED" || job.status === "PAID") throw problem(409, "Conflict", "job_closed", "This job is closed; photos can no longer be added.");
    if (principal.role !== "ADMIN" && principal.role !== "CITY_MANAGER" && job.status === "DONE") {
      throw problem(409, "Conflict", "job_closed", "This job is finished; ask a manager to add photos.");
    }
    const photoId = randomUUID();
    const key = storageKeyFor(job.companyId, job.id, photoId, input.mimeType);
    const row = await tx.jobPhoto.create({
      data: { id: photoId, companyId: job.companyId, cityId: job.cityId, jobId: job.id, uploadedById: principal.userId, kind: input.kind, status: "PENDING", storageKey: key, mimeType: input.mimeType, sizeBytes: input.sizeBytes, caption: input.caption ?? null, takenAt: input.takenAt ? new Date(input.takenAt) : null },
      select: PHOTO_COLUMNS,
    });
    const signed = await this.storage.signUpload({ key, contentType: input.mimeType, maxBytes: input.sizeBytes, expiresInSec: clampUrlTtl(PHOTO_URL_TTL_SEC) });
    await this.audit.record({ action: "CREATE", entity: "job_photo", entityId: photoId, cityId: job.cityId, after: { jobId: job.id, kind: input.kind, mimeType: input.mimeType, sizeBytes: input.sizeBytes } });
    return {
      photo: toJobPhoto(row, principal.userId),
      upload: { method: "PUT", url: signed.url, headers: signed.headers, expiresAt: signed.expiresAt.toISOString(), maxBytes: input.sizeBytes },
    };
  }

  /** After the file was sent: checks the STORED object (it exists, its size, its real type from the first bytes) and only then sets READY. */
  async confirm(jobId: string, photoId: string, principal: Principal, now: Date = new Date()): Promise<JobPhoto> {
    const tx = this.db.tx;
    const row = await tx.jobPhoto.findFirst({ where: { id: photoId, jobId, deletedAt: null }, select: { ...PHOTO_COLUMNS, storageKey: true, cityId: true } });
    if (!row) throw notFound();
    const isManager = principal.role === "ADMIN" || principal.role === "CITY_MANAGER";
    if (!isManager && row.uploadedById !== principal.userId) throw notFound(); // a colleague's photo on the same job is theirs to confirm
    if (row.status === "READY") return toJobPhoto(row, principal.userId);

    const stored = await this.storage.stat(row.storageKey);
    if (!stored || stored.sizeBytes < 1) throw problem(409, "Conflict", "photo_not_uploaded", "The file has not been uploaded yet.");
    if (stored.sizeBytes > row.sizeBytes) {
      await this.storage.remove(row.storageKey);
      throw problem(422, "Unprocessable Content", "photo_too_large", "The uploaded file is larger than announced and was discarded.");
    }
    const head = await this.storage.readHead(row.storageKey, 32);
    if (!head || sniffImageMime(head) !== row.mimeType) {
      await this.storage.remove(row.storageKey);
      throw problem(422, "Unprocessable Content", "photo_type_not_allowed", "The uploaded file is not the type announced and was discarded.");
    }
    const moved = await tx.jobPhoto.updateMany({ where: { id: photoId, status: "PENDING" }, data: { status: "READY", readyAt: now, sizeBytes: stored.sizeBytes } });
    if (moved.count === 0) throw notFound();
    await this.audit.record({ action: "UPDATE", entity: "job_photo", entityId: photoId, cityId: row.cityId, before: { status: "PENDING" }, after: { status: "READY", sizeBytes: stored.sizeBytes } });
    const fresh = await tx.jobPhoto.findFirst({ where: { id: photoId }, select: PHOTO_COLUMNS });
    return toJobPhoto(fresh ?? { ...row, status: "READY", sizeBytes: stored.sizeBytes }, principal.userId);
  }

  /** A 5-minute link to ONE photo. The row is read as the caller first: if RLS hides it, there is no URL (404). */
  async downloadUrl(jobId: string, photoId: string, principal: Principal): Promise<PhotoDownloadUrl> {
    await this.throttle(principal);
    const row = await this.db.tx.jobPhoto.findFirst({ where: { id: photoId, jobId, deletedAt: null, status: "READY" }, select: { storageKey: true } });
    if (!row) throw notFound();
    const signed = await this.storage.signDownload({ key: row.storageKey, expiresInSec: clampUrlTtl(PHOTO_URL_TTL_SEC) });
    return { url: signed.url, expiresAt: signed.expiresAt.toISOString() };
  }
}
