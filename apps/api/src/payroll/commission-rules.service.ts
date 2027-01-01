import { Injectable } from "@nestjs/common";
import type { CommissionRule, CreateCommissionRuleInput, EndCommissionRuleInput } from "@dispatchly/shared";
import type { Prisma } from "@prisma/client";
import type { Principal } from "../auth/principal.js";
import { ProblemException } from "../common/problem-details.js";
import { DbContextService } from "../db/db-context.service.js";
import { toCommissionRule } from "./pay-mapper.js";

/**
 * Commission rules (docs/PAYROLL.md §3). Plain writes by an ADMIN under RLS. The `commission_rules_guard` trigger refuses past dates, overlaps
 * and edits of a used rule, and another trigger writes the audit row, so nothing here checks or audits a second time.
 */
@Injectable()
export class CommissionRulesService {
  constructor(private readonly db: DbContextService) {}

  /** Every rule of the company, latest start first. A company has a handful, so there is no paging. */
  async list(): Promise<CommissionRule[]> {
    const rows = await this.db.tx.commissionRule.findMany({ orderBy: [{ effectiveFrom: "desc" }, { id: "asc" }] });
    return rows.map(toCommissionRule);
  }

  async create(input: CreateCommissionRuleInput, principal: Principal): Promise<CommissionRule> {
    const { effectiveFrom, ...rest } = input;
    const tiers = rest.kind === "TIERED" ? { tiers: rest.tiers as unknown as Prisma.InputJsonValue } : {};
    const row = await this.db.tx.commissionRule.create({ data: { ...rest, ...tiers, companyId: principal.companyId, effectiveFrom: new Date(effectiveFrom) } });
    return toCommissionRule(row);
  }

  async end(id: string, input: EndCommissionRuleInput): Promise<CommissionRule> {
    const tx = this.db.tx;
    if (!(await tx.commissionRule.findFirst({ where: { id }, select: { id: true } }))) {
      throw new ProblemException({ type: "about:blank", title: "Not Found", status: 404, detail: "The commission rule does not exist or you cannot access it.", code: "not_found" });
    }
    return toCommissionRule(await tx.commissionRule.update({ where: { id }, data: { effectiveTo: new Date(input.effectiveTo) } }));
  }
}
