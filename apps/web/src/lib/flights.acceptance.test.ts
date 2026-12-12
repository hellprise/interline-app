// Acceptance tests for the walking skeleton, part 1 — apps/web.
// Copy this file to apps/web/src/lib/flights.acceptance.test.ts and do not edit it.
// getFlight is the only place where web talks to core. A fake fetch plays core here,
// so the file needs neither a running core nor a network.
import type { FlightJson } from "@interline/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoreRequestError, getFlight, type CoreDeps } from "./flights.ts";

const flight: FlightJson = {
  key: "Q7-123-2026-11-02",
  number: 123,
  departure: "2026-11-02T08:00:00.000Z",
  arrival: "2026-11-02T09:30:00.000Z",
  airline: { code: "Q7", name: "Interline Air" },
  from: { iata: "LIS", name: "Lisbon", country: "PT" },
  to: { iata: "MAD", name: "Madrid", country: "ES" },
  availability: {
    status: "ok",
    cabins: [
      { cabin: "business", available: 0 },
      { cabin: "economy", available: 42 },
    ],
  },
};

// A fake core: every request gets this answer (or this network error), and every call is recorded.
function core(answer: () => Promise<Response>) {
  const fetch = vi.fn<typeof globalThis.fetch>(() => answer());
  const deps: CoreDeps = { baseUrl: "http://core.test", fetch, timeoutMs: 1_000 };
  return { fetch, deps };
}

const problem = (status: number) =>
  Response.json({ type: "about:blank", status }, { status, headers: { "content-type": "application/problem+json" } });

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("getFlight: what the flight page gets from core", () => {
  it("a flight core knows → { kind: 'found', flight }, the JSON as core sent it", async () => {
    const { fetch, deps } = core(() => Promise.resolve(Response.json(flight)));
    await expect(getFlight("Q7-123-2026-11-02", deps)).resolves.toEqual({ kind: "found", flight });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toBe("http://core.test/v1/flights/Q7-123-2026-11-02");
  });

  it("asks core on every request: cache 'no-store', seats change every minute", async () => {
    const { fetch, deps } = core(() => Promise.resolve(Response.json(flight)));
    await getFlight("Q7-123-2026-11-02", deps);
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ cache: "no-store" });
  });

  it("engine down is not web's problem: availability 'unavailable' comes through as a found flight", async () => {
    const withoutSeats: FlightJson = { ...flight, availability: { status: "unavailable" } };
    const { deps } = core(() => Promise.resolve(Response.json(withoutSeats)));
    await expect(getFlight("Q7-123-2026-11-02", deps)).resolves.toEqual({ kind: "found", flight: withoutSeats });
  });

  it("core answers 404 → { kind: 'not-found' }", async () => {
    const { deps } = core(() => Promise.resolve(problem(404)));
    await expect(getFlight("Q7-999-2026-11-02", deps)).resolves.toEqual({ kind: "not-found" });
  });

  it.each([
    ["garbage", "format"],
    ["aa-1-2026-11-02", "airline"],
    ["Q7-0123-2026-11-02", "number"],
    ["Q7-123-2026-02-30", "date"],
  ])("'%s' is not a flight key → { kind: 'invalid-key', reason: '%s' }, and core is not asked", async (key, reason) => {
    const { fetch, deps } = core(() => Promise.resolve(Response.json(flight)));
    await expect(getFlight(key, deps)).resolves.toEqual({ kind: "invalid-key", reason });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([400, 500, 503])("core answers %i → CoreRequestError: the page cannot show anything true", async (status) => {
    const { deps } = core(() => Promise.resolve(problem(status)));
    await expect(getFlight("Q7-123-2026-11-02", deps)).rejects.toBeInstanceOf(CoreRequestError);
  });

  it("core does not answer at all → CoreRequestError, with the fetch error as its cause", async () => {
    const refused = new TypeError("fetch failed");
    const { deps } = core(() => Promise.reject(refused));
    const error: unknown = await getFlight("Q7-123-2026-11-02", deps).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CoreRequestError);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).cause).toBe(refused);
  });

  it("core hangs → CoreRequestError after timeoutMs, not a page that never loads", async () => {
    // Answers only when the request is aborted: the way a hung server looks to fetch.
    const fetch = vi.fn<typeof globalThis.fetch>(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          const signal = init?.signal;
          signal?.addEventListener("abort", () => reject(signal.reason as Error));
        }),
    );
    const started = Date.now();
    const result = getFlight("Q7-123-2026-11-02", { baseUrl: "http://core.test", fetch, timeoutMs: 50 });
    await expect(result).rejects.toBeInstanceOf(CoreRequestError);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("without deps it calls the global fetch at CORE_URL", async () => {
    vi.stubEnv("CORE_URL", "http://core-from-env.test");
    const fetch = vi.fn<typeof globalThis.fetch>(() => Promise.resolve(Response.json(flight)));
    vi.stubGlobal("fetch", fetch);
    await expect(getFlight("Q7-123-2026-11-02")).resolves.toEqual({ kind: "found", flight });
    expect(fetch.mock.calls[0]?.[0]).toBe("http://core-from-env.test/v1/flights/Q7-123-2026-11-02");
  });
});
