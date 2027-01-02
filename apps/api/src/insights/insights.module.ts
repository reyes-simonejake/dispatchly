import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { AdDataService } from "./ad-data.service.js";
import { InsightsController } from "./insights.controller.js";
import { InsightsService } from "./insights.service.js";

/** Phase 5 dashboards, ad costs import and conversion export (docs/INSIGHTS.md). */
@Module({
  imports: [AuthModule],
  controllers: [InsightsController],
  providers: [InsightsService, AdDataService],
})
export class InsightsModule {}
