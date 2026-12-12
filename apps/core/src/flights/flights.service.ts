import { Inject, Injectable, Logger } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service.ts";
import type { ParsedFlightKey } from "./parse-flight-key.pipe.ts";
import type { Availability, FlightJson } from "@interline/contracts";
import {
  ENGINE_CLIENT,
  EngineUnavailableError,
  type EngineClient,
} from "../engine/engine-client.ts";

const airportFields = { iata: true, name: true, country: true } as const;

@Injectable()
export class FlightsService {
  private readonly logger = new Logger(FlightsService.name);
  private readonly prisma: PrismaService;
  private readonly engine: EngineClient;

  constructor(
    prisma: PrismaService,
    // @Inject with a token: EngineClient is an interface and does not exist at runtime.
    @Inject(ENGINE_CLIENT) engine: EngineClient,
  ) {
    this.prisma = prisma;
    this.engine = engine;
  }

  async findByKey(parsed: ParsedFlightKey): Promise<FlightJson | null> {
    const flight = await this.prisma.flight.findUnique({
      where: {
        key: parsed.key,
      },
      select: {
        key: true,
        number: true,
        arrTimeUtc: true,
        depTimeUtc: true,
        airline: {
          select: {
            code: true,
            name: true,
          },
        },
        origin: { select: airportFields },
        destination: { select: airportFields },
      },
    });

    if (flight === null) return null;

    return {
      key: flight.key,
      number: flight.number,
      departure: flight.depTimeUtc.toISOString(),
      arrival: flight.arrTimeUtc.toISOString(),
      airline: flight.airline,
      from: flight.origin,
      to: flight.destination,
      availability: await this.availability(flight.key),
    };
  }

  private async availability(flightKey: string): Promise<Availability> {
    try {
      return {
        status: "ok",
        cabins: await this.engine.getAvailability(flightKey),
      };
    } catch (error) {
      if (!(error instanceof EngineUnavailableError)) throw error;
      this.logger.warn(`seats of ${flightKey} unavailable: ${error.message}`);
      return { status: "unavailable" };
    }
  }
}
