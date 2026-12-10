import { Global, Module } from "@nestjs/common";
import { RoutingModule } from "../routing/routing.module.js";
import { BullQueueService } from "./bull-queue.service.js";
import { LeadWorker } from "./lead-worker.service.js";
import { QUEUE_PORT } from "./queue.port.js";
import { SweeperRegistrar } from "./sweeper-registrar.service.js";

/** BullMQ producer (global, injected as QUEUE_PORT) and the in-process worker. */
@Global()
@Module({
  imports: [RoutingModule],
  providers: [BullQueueService, { provide: QUEUE_PORT, useExisting: BullQueueService }, LeadWorker, SweeperRegistrar],
  exports: [QUEUE_PORT, BullQueueService],
})
export class QueueModule {}
