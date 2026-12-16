import { Controller, Get, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { PriceListItem, PriceListQuery } from "@dispatchly/shared";
import { z } from "zod";
import { CityScoped, Roles } from "../auth/decorators.js";
import { zodToOpenApi } from "../common/openapi.js";
import { PricingService } from "./pricing.service.js";

/**
 * The price list, for building quotes. Not for subcontractors (role guard here, RLS in Postgres). With `cityId` the caller must be allowed in
 * that city; without it RLS limits the list to the caller's own cities plus items sold everywhere.
 */
@ApiTags("pricing")
@ApiBearerAuth()
@Roles("ADMIN", "CITY_MANAGER", "STAFF")
@Controller("price-items")
export class PricingController {
  constructor(private readonly pricing: PricingService) {}

  @CityScoped({ from: "query", key: "cityId" })
  @Get()
  @ApiOkResponse({ description: "Active price-list items, by service then kind then price.", schema: zodToOpenApi(z.array(PriceListItem)) })
  list(@Query({ schema: PriceListQuery }) query: PriceListQuery) {
    return this.pricing.list(query);
  }
}
