import { Body, Controller, Get, Header, HttpCode, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOkResponse, ApiResponse, ApiTags } from "@nestjs/swagger";
import { CampaignReport, ConversionExportQuery, ConversionRow, ImportAdSpendInput, ImportAdSpendResult, InsightOverview, InsightQuery, MoneyInsightQuery, MoneyReport, OperationsReport } from "@dispatchly/shared";
import { z } from "zod";
import { CurrentPrincipal, Roles } from "../auth/decorators.js";
import type { Principal } from "../auth/principal.js";
import { Audited } from "../common/audited.js";
import { problemResponse, zodToOpenApi } from "../common/openapi.js";
import { AdDataService } from "./ad-data.service.js";
import { InsightsService } from "./insights.service.js";

const badPeriod = { status: 400, ...problemResponse("`validation_failed`: e.g. `from` after `to`, or more than 366 days.") };
const forbidden = { status: 403, ...problemResponse("`role_forbidden`.") };

/** Dashboards (docs/INSIGHTS.md): ADMIN every city, CITY_MANAGER own cities. A `cityId` outside your cities gives an empty report. */
@ApiTags("insights")
@ApiBearerAuth()
@Controller("insights")
export class InsightsController {
  constructor(
    private readonly insights: InsightsService,
    private readonly ads: AdDataService,
  ) {}

  /** Money, jobs, bookings and reply time, against the previous period, by city, service and week. */
  @Roles("ADMIN", "CITY_MANAGER")
  @Get("overview")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ description: "The overview.", schema: zodToOpenApi(InsightOverview) })
  @ApiResponse(badPeriod)
  @ApiResponse(forbidden)
  overview(@Query({ schema: InsightQuery }) query: InsightQuery, @CurrentPrincipal() principal: Principal): Promise<InsightOverview> {
    return this.insights.overview(query, principal);
  }

  /** Cost, people, bookings and money per ad campaign. `noSpendReason` says why a cost is missing. */
  @Roles("ADMIN", "CITY_MANAGER")
  @Get("campaigns")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ description: "One row per campaign with activity, highest revenue first.", schema: zodToOpenApi(CampaignReport) })
  @ApiResponse(badPeriod)
  @ApiResponse(forbidden)
  campaigns(@Query({ schema: InsightQuery }) query: InsightQuery, @CurrentPrincipal() principal: Principal): Promise<CampaignReport> {
    return this.insights.campaigns(query, principal);
  }

  /** On time, cancelled, late replies, and how busy each person is. */
  @Roles("ADMIN", "CITY_MANAGER")
  @Get("operations")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ description: "The operations report.", schema: zodToOpenApi(OperationsReport) })
  @ApiResponse(badPeriod)
  @ApiResponse(forbidden)
  operations(@Query({ schema: InsightQuery }) query: InsightQuery, @CurrentPrincipal() principal: Principal): Promise<OperationsReport> {
    return this.insights.operations(query, principal);
  }

  /** What customers owe and how late it is, and pay approved but not paid out. As of now. */
  @Roles("ADMIN", "CITY_MANAGER")
  @Get("money")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ description: "The money report.", schema: zodToOpenApi(MoneyReport) })
  @ApiResponse(forbidden)
  money(@Query({ schema: MoneyInsightQuery }) query: MoneyInsightQuery, @CurrentPrincipal() principal: Principal): Promise<MoneyReport> {
    return this.insights.money(query, principal);
  }

  /** Ad costs per campaign and day, all rows or none. Sending a day again replaces it. */
  @Roles("ADMIN")
  @Audited({ entity: "ad_spend", action: "UPDATE" })
  @Post("ad-spend/import")
  @HttpCode(200)
  @ApiOkResponse({ description: "How many days were added and replaced.", schema: zodToOpenApi(ImportAdSpendResult) })
  @ApiResponse({ status: 400, ...problemResponse("`validation_failed`: a field, more than 150 rows, or a campaign and day twice.") })
  @ApiResponse(forbidden)
  @ApiResponse({ status: 422, ...problemResponse("`campaign_unknown` or `campaign_not_an_ad`, with the rows in `errors`.") })
  importSpend(@Body({ schema: ImportAdSpendInput }) body: ImportAdSpendInput, @CurrentPrincipal() principal: Principal): Promise<ImportAdSpendResult> {
    return this.ads.importSpend(body, principal);
  }

  /** Paid jobs that began with an ad click, to upload to the ad platform. Click ids only, no customer details. Each export is audited. */
  @Roles("ADMIN")
  @Get("conversions")
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ description: "The conversions, oldest first.", schema: zodToOpenApi(z.array(ConversionRow)) })
  @ApiResponse(badPeriod)
  @ApiResponse(forbidden)
  @ApiResponse({ status: 422, ...problemResponse("`export_too_large`: more than 5000 rows.") })
  conversions(@Query({ schema: ConversionExportQuery }) query: ConversionExportQuery, @CurrentPrincipal() principal: Principal): Promise<ConversionRow[]> {
    return this.ads.conversions(query, principal);
  }
}
