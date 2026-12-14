import { Global, Module } from "@nestjs/common";
import { SchedulingController } from "./scheduling.controller.js";
import { SchedulingService } from "./scheduling.service.js";
import { ScheduleGuard } from "./schedule-guard.js";

/** The schedule guard is shared by bookings and jobs, so this module is global. */
@Global()
@Module({ controllers: [SchedulingController], providers: [SchedulingService, ScheduleGuard], exports: [ScheduleGuard] })
export class SchedulingModule {}
