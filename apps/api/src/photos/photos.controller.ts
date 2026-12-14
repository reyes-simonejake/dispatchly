import { Body, Controller, Get, HttpCode, Param, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiCreatedResponse, ApiOkResponse, ApiResponse, ApiTags } from "@nestjs/swagger";
import { CreatePhotoInput, JobPhoto, PhotoDownloadUrl, PhotoUploadTicket, Uuid } from "@dispatchly/shared";
import { z } from "zod";
import { CurrentPrincipal, Roles } from "../auth/decorators.js";
import type { Principal } from "../auth/principal.js";
import { Audited } from "../common/audited.js";
import { problemResponse, zodToOpenApi } from "../common/openapi.js";
import { PhotosService } from "./photos.service.js";

/**
 * Before and after photos. Managers see their city's jobs; STAFF and SUBCONTRACTOR only jobs they are assigned to (RLS decides, a job that is not
 * theirs is a 404). The response never contains a storage key. Upload and download links are signed for ONE key and last 5 minutes at most.
 */
@ApiTags("photos")
@ApiBearerAuth()
@Roles("ADMIN", "CITY_MANAGER", "STAFF", "SUBCONTRACTOR")
@Controller("jobs/:jobId/photos")
export class PhotosController {
  constructor(private readonly photos: PhotosService) {}

  @Get()
  @ApiOkResponse({ description: "Photo metadata for the job (no URLs).", schema: zodToOpenApi(z.array(JobPhoto)) })
  @ApiResponse({ status: 404, ...problemResponse("No such job in your scope.") })
  list(@Param("jobId", { schema: Uuid }) jobId: string, @CurrentPrincipal() principal: Principal) {
    return this.photos.list(jobId, principal);
  }

  /** Step 1. Announce the photo (type and size); get a PENDING record and a one-key upload ticket. Step 2: `PUT` the bytes to the ticket's url with its headers. Step 3: `POST .../confirm`. */
  @Audited({ entity: "job_photo", action: "CREATE" })
  @Post()
  @ApiCreatedResponse({ description: "The pending photo and how to upload it.", schema: zodToOpenApi(PhotoUploadTicket) })
  @ApiResponse({ status: 404, ...problemResponse("No such job in your scope.") })
  @ApiResponse({ status: 409, ...problemResponse("`job_closed` or `photo_limit_reached` (40 per job).") })
  @ApiResponse({ status: 422, ...problemResponse("`photo_type_not_allowed` (JPEG, PNG, WebP, HEIC) or `photo_too_large` (1 byte to 10 MB).") })
  @ApiResponse({ status: 429, ...problemResponse("Too many upload links requested. See Retry-After.") })
  create(@Param("jobId", { schema: Uuid }) jobId: string, @Body({ schema: CreatePhotoInput }) body: CreatePhotoInput, @CurrentPrincipal() principal: Principal) {
    return this.photos.create(jobId, body, principal);
  }

  /** Step 3. The server checks the stored file (size, real type from its first bytes) and only then marks the photo READY. Repeating it is harmless. */
  @Audited({ entity: "job_photo", action: "UPDATE" })
  @Post(":photoId/confirm")
  @HttpCode(200)
  @ApiOkResponse({ description: "The photo, READY.", schema: zodToOpenApi(JobPhoto) })
  @ApiResponse({ status: 404, ...problemResponse("Not your photo or job.") })
  @ApiResponse({ status: 409, ...problemResponse("`photo_not_uploaded`: no file yet.") })
  @ApiResponse({ status: 422, ...problemResponse("`photo_type_not_allowed` or `photo_too_large`: the stored file did not match what was announced, and was discarded.") })
  confirm(@Param("jobId", { schema: Uuid }) jobId: string, @Param("photoId", { schema: Uuid }) photoId: string, @CurrentPrincipal() principal: Principal) {
    return this.photos.confirm(jobId, photoId, principal);
  }

  /** A link to ONE photo that works for at most 5 minutes. Do not store or log it. */
  @Get(":photoId/url")
  @ApiOkResponse({ description: "Short-lived download link.", schema: zodToOpenApi(PhotoDownloadUrl) })
  @ApiResponse({ status: 404, ...problemResponse("No such ready photo that you may see.") })
  @ApiResponse({ status: 429, ...problemResponse("Too many links requested. See Retry-After.") })
  url(@Param("jobId", { schema: Uuid }) jobId: string, @Param("photoId", { schema: Uuid }) photoId: string, @CurrentPrincipal() principal: Principal) {
    return this.photos.downloadUrl(jobId, photoId, principal);
  }
}
