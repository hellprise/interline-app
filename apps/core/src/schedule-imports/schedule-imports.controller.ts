import {
  Controller,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import {
  ScheduleImportsService,
  type ImportView,
} from "./schedule-imports.service.ts";

@Controller("v1/schedule-imports")
export class ScheduleImportsController {
  private readonly scheduleImportsService: ScheduleImportsService;

  constructor(scheduleImportsService: ScheduleImportsService) {
    this.scheduleImportsService = scheduleImportsService;
  }

  @Post()
  importCsv(@Req() req: Request): Promise<ImportView> {
    return this.scheduleImportsService.importCsv(req);
  }

  @HttpCode(200)
  @Post("/:id/publish")
  publish(@Param("id", ParseIntPipe) id: number) {
    return this.scheduleImportsService.publish(id);
  }
}
