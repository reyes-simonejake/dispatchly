import { Module } from "@nestjs/common";
import { CrewController } from "./crew.controller.js";
import { CrewService } from "./crew.service.js";
import { JobsController } from "./jobs.controller.js";
import { JobsService } from "./jobs.service.js";

@Module({ controllers: [JobsController, CrewController], providers: [JobsService, CrewService] })
export class JobsModule {}
