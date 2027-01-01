import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { CallerTxService } from "../payments/caller-tx.service.js";
import { CommissionRulesController } from "./commission-rules.controller.js";
import { CommissionRulesService } from "./commission-rules.service.js";
import { JobPayoutsController } from "./job-payouts.controller.js";
import { MyPayController } from "./my-pay.controller.js";
import { PayRunsController } from "./pay-runs.controller.js";
import { PayRunsService } from "./pay-runs.service.js";
import { PayStatementsController } from "./pay-statements.controller.js";

/** Phase 4c commission and staff pay (docs/PAYROLL.md): rules, pay runs, statements, "My pay" and subcontractors' agreed amounts. */
@Module({
  imports: [AuthModule],
  controllers: [CommissionRulesController, PayRunsController, PayStatementsController, MyPayController, JobPayoutsController],
  providers: [CallerTxService, CommissionRulesService, PayRunsService],
})
export class PayrollModule {}
