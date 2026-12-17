import { Body, Controller, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiCreatedResponse, ApiResponse, ApiTags } from "@nestjs/swagger";
import { BookingResult, CreateBookingInput, ScheduleConflictProblem } from "@dispatchly/shared";
import { CurrentPrincipal, Roles } from "../auth/decorators.js";
import type { Principal } from "../auth/principal.js";
import { Audited } from "../common/audited.js";
import { problemResponse, zodToOpenApi } from "../common/openapi.js";
import { BookingsService } from "./bookings.service.js";

@ApiTags("bookings")
@ApiBearerAuth()
@Roles("ADMIN", "CITY_MANAGER")
@Controller("bookings")
export class BookingsController {
  constructor(private readonly bookings: BookingsService) {}

  /**
   * Book an ACCEPTED quote: creates the booking and its job (SCHEDULED), copies the service checklist, assigns the crew (first = lead) and marks the lead
   * BOOKED, all or nothing. A crew conflict is a 409 `schedule_conflict`: repeat the SAME request with `override.reason` to book anyway (recorded as an
   * OVERRIDE). An address outside the service area is a 422 `outside_service_area` unless `allowOutsideArea` is true.
   */
  @Audited({ entity: "booking", action: "CREATE" })
  @Post()
  @ApiCreatedResponse({ description: "The booking and its job.", schema: zodToOpenApi(BookingResult) })
  @ApiResponse({
    status: 409,
    description: "`schedule_conflict` (with `conflicts` and `overrideAllowed`), `quote_not_accepted` or `booking_exists`.",
    content: { "application/problem+json": { schema: zodToOpenApi(ScheduleConflictProblem) } },
  })
  @ApiResponse({ status: 404, ...problemResponse("No such quote in your scope (another city's quote is a 404).") })
  @ApiResponse({ status: 422, ...problemResponse("`outside_service_area`, `service_required`, `service_not_found`, `address_not_found`, `address_required` (no address sent and the quote has none, or it was deleted), `invalid_slot` or `crew_not_eligible`.") })
  create(@Body({ schema: CreateBookingInput }) body: CreateBookingInput, @CurrentPrincipal() principal: Principal) {
    return this.bookings.create(body, principal);
  }
}
