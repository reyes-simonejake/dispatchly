import { Controller, Get, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { MyPayStatement, PageQuery } from "@dispatchly/shared";
import { z } from "zod";
import { Roles } from "../auth/decorators.js";
import { zodToOpenApi } from "../common/openapi.js";
import { PayRunsService } from "./pay-runs.service.js";

/** "My pay": the caller's own approved statements, with no rate, base or customer price (docs/PAYROLL.md §6, P9). */
@ApiTags("payroll")
@ApiBearerAuth()
@Roles("CITY_MANAGER", "STAFF", "SUBCONTRACTOR")
@Controller("me/pay-statements")
export class MyPayController {
  constructor(private readonly pay: PayRunsService) {}

  @Get()
  @ApiOkResponse({ description: "Own APPROVED and PAID statements, newest period first. Fewer than `pageSize` means the last page.", schema: zodToOpenApi(z.array(MyPayStatement)) })
  list(@Query({ schema: PageQuery }) query: PageQuery): Promise<MyPayStatement[]> {
    return this.pay.myStatements(query);
  }
}
