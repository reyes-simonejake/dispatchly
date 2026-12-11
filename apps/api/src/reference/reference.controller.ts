import { Controller, Get, Param } from "@nestjs/common";
import { ApiBearerAuth, ApiOkResponse, ApiResponse, ApiTags } from "@nestjs/swagger";
import { ReferenceData, WidgetCatalogue, WidgetKey } from "@dispatchly/shared";
import { CurrentPrincipal, Public, Roles } from "../auth/decorators.js";
import type { Principal } from "../auth/principal.js";
import { problemResponse, zodToOpenApi } from "../common/openapi.js";
import { RateLimit } from "../common/rate-limit.guard.js";
import { ReferenceService } from "./reference.service.js";

@ApiTags("reference")
@Controller()
export class ReferenceController {
  constructor(private readonly reference: ReferenceService) {}

  @Roles("ADMIN", "CITY_MANAGER", "STAFF")
  @ApiBearerAuth()
  @Get("reference")
  @ApiOkResponse({ description: "Cities, services and assignable people in the caller's scope.", schema: zodToOpenApi(ReferenceData) })
  @ApiResponse({ status: 403, ...problemResponse("Role not allowed (subcontractors).") })
  get(@CurrentPrincipal() principal: Principal) {
    return this.reference.forPrincipal(principal);
  }

  /** What the public booking form offers for one company. No login; the widget key is public. */
  @Public()
  @RateLimit({ limit: 60, windowSec: 60 })
  @Get("public/widgets/:widgetKey")
  @ApiOkResponse({ description: "The company's name and its active cities and services.", schema: zodToOpenApi(WidgetCatalogue) })
  @ApiResponse({ status: 404, ...problemResponse("Unknown or disabled widget key.") })
  widget(@Param("widgetKey", { schema: WidgetKey }) widgetKey: string) {
    return this.reference.forWidget(widgetKey);
  }
}
