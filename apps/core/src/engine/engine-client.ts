import type { CabinSeats } from "@interline/contracts";

export interface EngineClient {
  getAvailability(flightKey: string): Promise<CabinSeats[]>;
}

// TypeScript erases interfaces at the runtime, so Nest needs a token to find the provider.
export const ENGINE_CLIENT = Symbol("ENGINE_CLIENT");

export class EngineUnavailableError extends Error {
  override name = "EngineUnavailableError";
}
