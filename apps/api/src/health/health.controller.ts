import { Controller, Get, HttpCode, Res } from "@nestjs/common";
import { ApiOkResponse, ApiResponse, ApiTags } from "@nestjs/swagger";
import { HealthResponse, ReadinessResponse } from "@dispatchly/shared";
import type { Response } from "express";
import { Public } from "../auth/decorators.js";
import { SkipRateLimit } from "../common/rate-limit.guard.js";
import { zodToOpenApi } from "../common/openapi.js";
import { DbContextService } from "../db/db-context.service.js";

@ApiTags("health")
@Public()
@SkipRateLimit()
@Controller("health")
export class HealthController {
  constructor(private readonly db: DbContextService) {}

  /** Liveness: the process is up. Never touches dependencies, so a DB outage does not get the API restarted. */
  @Get()
  @HttpCode(200)
  @ApiOkResponse({ description: "The process is running.", schema: zodToOpenApi(HealthResponse) })
  live(): HealthResponse {
    return { status: "ok" };
  }

  /** Readiness: the database answers and the RLS app role can be assumed. 503 when not ready. */
  @Get("ready")
  @ApiOkResponse({ description: "Ready to serve traffic.", schema: zodToOpenApi(ReadinessResponse) })
  @ApiResponse({ status: 503, description: "A dependency is down.", schema: zodToOpenApi(ReadinessResponse) })
  async ready(@Res({ passthrough: true }) res: Response): Promise<ReadinessResponse> {
    const up = await this.db.ping();
    res.status(up ? 200 : 503);
    return { status: up ? "ok" : "error", checks: { database: up ? "up" : "down" } };
  }
}
