import { Controller, Get, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOkResponse, ApiResponse, ApiTags } from "@nestjs/swagger";
import { CrewSuggestion, CrewSuggestionQuery, ScheduleCheckQuery, ScheduleCheckResult } from "@dispatchly/shared";
import { z } from "zod";
import { CityScoped, Roles } from "../auth/decorators.js";
import { problemResponse, zodToOpenApi } from "../common/openapi.js";
import { SchedulingService } from "./scheduling.service.js";

/** Advisory scheduling reads for managers and admins. They change nothing; the double-booking rule itself lives in the database. */
@ApiTags("scheduling")
@ApiBearerAuth()
@Roles("ADMIN", "CITY_MANAGER")
@Controller("schedule")
export class SchedulingController {
  constructor(private readonly scheduling: SchedulingService) {}

  /** Who in this list is free for the slot, and why not for the others (double booked incl. the city's travel buffer, approved time off, off shift). Also the service area. */
  @CityScoped({ from: "query", key: "cityId" })
  @Get("check")
  @ApiOkResponse({ description: "Free people, conflicts and the service-area answer.", schema: zodToOpenApi(ScheduleCheckResult) })
  @ApiResponse({ status: 403, ...problemResponse("`city_forbidden`.") })
  @ApiResponse({ status: 422, ...problemResponse("`crew_not_eligible`.") })
  check(@Query({ schema: ScheduleCheckQuery }) query: ScheduleCheckQuery) {
    return this.scheduling.check(query);
  }

  /** Ranked people for a slot (nearest, free, best rated) with a plain explanation each. The manager confirms; nothing is assigned. */
  @CityScoped({ from: "query", key: "cityId" })
  @Get("crew-suggestions")
  @ApiOkResponse({ description: "Best first.", schema: zodToOpenApi(z.array(CrewSuggestion)) })
  @ApiResponse({ status: 403, ...problemResponse("`city_forbidden`.") })
  suggestions(@Query({ schema: CrewSuggestionQuery }) query: CrewSuggestionQuery) {
    return this.scheduling.crewSuggestions(query);
  }
}
