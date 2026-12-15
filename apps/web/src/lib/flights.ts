import {
  parseFlightKey,
  type FlightJson,
  type ParseFlightKeyResult,
} from "@interline/contracts";

type KeyError = Extract<ParseFlightKeyResult, { ok: false }>["error"]; // "format" | "airline" | "number" | "date"

export type FlightResult =
  | { kind: "found"; flight: FlightJson }
  | { kind: "not-found" }
  | { kind: "invalid-key"; reason: KeyError };

export class CoreRequestError extends Error {
  override name = "CoreRequestError";
}

export interface CoreDeps {
  baseUrl: string;
  fetch: typeof fetch;
  timeoutMs: number;
}

function defaultDeps(): CoreDeps {
  return {
    baseUrl: process.env.CORE_URL ?? "http://127.0.0.1:3000",
    fetch: fetch,
    timeoutMs: 5_000,
  };
}

export async function getFlight(
  key: string,
  deps: CoreDeps = defaultDeps(),
): Promise<FlightResult> {
  const parsed = parseFlightKey(key);
  if (!parsed.ok) return { kind: "invalid-key", reason: parsed.error };

  let res: Response;
  try {
    res = await deps.fetch(
      `${deps.baseUrl.replace(/\/+$/, "")}/v1/flights/${parsed.key}`,
      {
        cache: "no-store", // Seat availability changes frequently, so never serve a cached response.
        signal: AbortSignal.timeout(deps.timeoutMs), // Prevent a hanging core from stalling page rendering.
      },
    );
  } catch (error) {
    throw new CoreRequestError("core did not answer", { cause: error });
  }

  if (res.status === 404) return { kind: "not-found" };
  if (!res.ok) throw new CoreRequestError(`core answered ${res.status}`);

  let flight: FlightJson;
  try {
    flight = (await res.json()) as FlightJson;
  } catch (error) {
    throw new CoreRequestError("core sent an unreadable body", {
      cause: error,
    });
  }

  return {
    kind: "found",
    flight: flight,
  };
}
