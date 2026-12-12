import { Module } from "@nestjs/common";
import { FlightsController } from "./flights.controller.ts";
import { FlightsService } from "./flights.service.ts";
import { EngineModule } from "../engine/engine.module.ts";

@Module({
  imports: [EngineModule],
  controllers: [FlightsController],
  providers: [FlightsService],
})
export class FlightsModule {}
