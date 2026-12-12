import { Injectable } from "@nestjs/common";
import { EngineUnavailableError, type EngineClient } from "./engine-client.ts";
import type { CabinSeats } from "@interline/contracts";

@Injectable()
export class UnavailableEngineClient implements EngineClient {
  getAvailability(flightKey: string): Promise<CabinSeats[]> {
    return Promise.reject(
      new EngineUnavailableError(`no engine client yet, flight ${flightKey}`),
    );
  }
}
