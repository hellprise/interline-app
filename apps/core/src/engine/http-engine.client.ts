import { Injectable } from "@nestjs/common";
import z from "zod";
import type { CabinSeats } from "@interline/contracts";
import type { components, paths } from "@interline/contracts/engine";
import { AppConfigService } from "../config/app-config.service.ts";
import { EngineUnavailableError, type EngineClient } from "./engine-client.ts";

const FlightAvailabilitySchema = z.object({
  flightKey: z.string(),
  cabins: z.array(z.object({ cabin: z.string(), available: z.int().min(0) })),
}) satisfies z.ZodType<components["schemas"]["FlightAvailability"]>;

const availabilityPath =
  "/v1/flights/{flightKey}/availability" satisfies keyof paths;

@Injectable()
export class HttpEngineClient implements EngineClient {
  private readonly config: AppConfigService;

  constructor(config: AppConfigService) {
    this.config = config;
  }

  async getAvailability(flightKey: string): Promise<CabinSeats[]> {
    const { status, body } = await this.ask(flightKey);

    if (status === 404 || status >= 500) {
      throw new EngineUnavailableError(`engine answered ${status}`);
    }

    if (status !== 200) {
      throw new Error(`engine answered ${status} to ${flightKey}`);
    }

    const parsed = FlightAvailabilitySchema.safeParse(body);
    if (!parsed.success) {
      throw new EngineUnavailableError(
        `engine broke the contract: ${firstIssueOf(parsed.error)}`,
        { cause: parsed.error },
      );
    }
    return parsed.data.cabins;
  }

  private async ask(
    flightKey: string,
  ): Promise<{ status: number; body: unknown }> {
    // Keep setup outside try so bugs in this code are not hidden as EngineUnavailableError.
    const url = this.url(flightKey);
    const signal = AbortSignal.timeout(this.config.engineTimeoutMs);

    try {
      const res = await fetch(url, { signal });
      if (res.ok) return { status: res.status, body: await res.json() };
      await res.body?.cancel();
      return { status: res.status, body: undefined };
    } catch (error) {
      throw new EngineUnavailableError(`engine call failed: ${rootOf(error)}`, {
        cause: error,
      });
    }
  }

  private url(flightKey: string): string {
    const path = availabilityPath.replace(
      "{flightKey}",
      encodeURIComponent(flightKey),
    );
    // replace() with pattern removes double slashing "//v1/..."
    return `${this.config.engineUrl.replace(/\/+$/, "")}${path}`;
  }
}

function firstIssueOf(error: z.ZodError): string {
  const [issue] = error.issues;
  if (issue === undefined) return "unknown";
  return `${issue.path.join(".") || "body"}: ${issue.message}`;
}

function rootOf(error: unknown): string {
  const root =
    error instanceof Error && error.cause instanceof Error
      ? error.cause
      : error;
  return root instanceof AggregateError
    ? root.errors.map(String).join(", ")
    : String(root);
}
