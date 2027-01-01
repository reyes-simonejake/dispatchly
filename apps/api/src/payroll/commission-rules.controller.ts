import { Body, Controller, Get, HttpCode, Param, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiCreatedResponse, ApiOkResponse, ApiResponse, ApiTags } from "@nestjs/swagger";
import { CommissionRule, CreateCommissionRuleInput, EndCommissionRuleInput, Uuid } from "@dispatchly/shared";
import { z } from "zod";
import { CurrentPrincipal, Roles } from "../auth/decorators.js";
import type { Principal } from "../auth/principal.js";
import { AuditExempt } from "../common/audited.js";
import { problemResponse, zodToOpenApi } from "../common/openapi.js";
import { CommissionRulesService } from "./commission-rules.service.js";

/** Commission rules (docs/PAYROLL.md §3): managers read them, only an ADMIN changes them. A change is "end the old one, add a new one". */
@ApiTags("payroll")
@ApiBearerAuth()
@Controller("commission-rules")
export class CommissionRulesController {
  constructor(private readonly rules: CommissionRulesService) {}

  @Roles("ADMIN", "CITY_MANAGER")
  @Get()
  @ApiOkResponse({ description: "Every rule, past and future, latest start first.", schema: zodToOpenApi(z.array(CommissionRule)) })
  list(): Promise<CommissionRule[]> {
    return this.rules.list();
  }

  @Roles("ADMIN")
  @AuditExempt() // a database trigger writes the audit row
  @Post()
  @ApiCreatedResponse({ description: "The new rule. A start of now is allowed; an earlier one is not.", schema: zodToOpenApi(CommissionRule) })
  @ApiResponse({ status: 409, ...problemResponse("`commission_rule_overlap`: end the other rule first.") })
  @ApiResponse({ status: 422, ...problemResponse("`commission_rule_backdated`, or an unknown service.") })
  create(@Body({ schema: CreateCommissionRuleInput }) body: CreateCommissionRuleInput, @CurrentPrincipal() principal: Principal): Promise<CommissionRule> {
    return this.rules.create(body, principal);
  }

  @Roles("ADMIN")
  @AuditExempt() // a database trigger writes the audit row
  @Post(":id/end")
  @HttpCode(200)
  @ApiOkResponse({ description: "The rule with its end set.", schema: zodToOpenApi(CommissionRule) })
  @ApiResponse({ status: 404, ...problemResponse("No such rule.") })
  @ApiResponse({ status: 409, ...problemResponse("`commission_rule_locked`: it has already ended. `commission_rule_overlap`: a later end would meet another rule.") })
  @ApiResponse({ status: 422, ...problemResponse("`commission_rule_backdated`, or `invalid_range` (not after its start).") })
  end(@Param("id", { schema: Uuid }) id: string, @Body({ schema: EndCommissionRuleInput }) body: EndCommissionRuleInput): Promise<CommissionRule> {
    return this.rules.end(id, body);
  }
}
