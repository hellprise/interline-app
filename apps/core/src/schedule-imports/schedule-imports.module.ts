import { Module } from "@nestjs/common";
import { ScheduleImportsController } from "./schedule-imports.controller.ts";
import { ScheduleImportsService } from "./schedule-imports.service.ts";
import { ScheduleImportsRepository } from "./schedule-imports.repository.ts";
import { ScheduleRepository } from "./schedule.repository.ts";

@Module({
  controllers: [ScheduleImportsController],
  providers: [
    ScheduleImportsService,
    ScheduleImportsRepository,
    ScheduleRepository,
  ],
})
export class ScheduleImportsModule {}
