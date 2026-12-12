import { Controller, Get, NotFoundException, Param } from "@nestjs/common";
import { FlightsService } from "./flights.service.ts";
import {
  ParseFlightKeyPipe,
  type ParsedFlightKey,
} from "./parse-flight-key.pipe.ts";
import type { FlightJson } from "@interline/contracts";

@Controller("/v1/flights")
export class FlightsController {
  private readonly flightService: FlightsService;

  constructor(flightService: FlightsService) {
    this.flightService = flightService;
  }

  @Get("/:key")
  async findByKey(
    @Param("key", ParseFlightKeyPipe) parsed: ParsedFlightKey,
  ): Promise<FlightJson> {
    const flight = await this.flightService.findByKey(parsed);

    if (flight === null)
      throw new NotFoundException(`Flight ${parsed.key} not found`);

    return flight;
  }
}
