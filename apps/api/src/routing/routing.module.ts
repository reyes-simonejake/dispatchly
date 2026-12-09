import { Module } from "@nestjs/common";
import { LeadJobProcessor } from "./lead-jobs.processor.js";
import { RoutingService } from "./routing.service.js";

@Module({
  providers: [RoutingService, LeadJobProcessor],
  exports: [RoutingService, LeadJobProcessor],
})
export class RoutingModule {}
