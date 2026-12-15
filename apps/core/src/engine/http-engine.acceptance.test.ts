// Acceptance tests for the walking skeleton, part 2 — the HTTP client of engine.
// Copy this file to apps/core/src/engine/http-engine.acceptance.test.ts and do not edit it.
// A real HTTP server on 127.0.0.1 plays engine. The client comes out of EngineModule by the ENGINE_CLIENT
// token and is configured by ENGINE_URL and ENGINE_TIMEOUT_MS. No Postgres is needed.
// `pnpm typecheck` checks the expectTypeOf lines (tsc checks them, not Vitest).
import "reflect-metadata";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import type { components, paths } from "@interline/contracts/engine";
import { ConfigModule } from "@nestjs/config";
import { Test, type TestingModule } from "@nestjs/testing";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { AppConfigModule } from "../config/app-config.module.ts";
import { EnvSchema } from "../config/env.schema.ts";
import { ENGINE_CLIENT, EngineUnavailableError, type EngineClient } from "./engine-client.ts";
import { EngineModule } from "./engine.module.ts";

const KEY = "Q7-123-2026-11-02";
// Not sorted on purpose: the client passes on engine's order, whatever it is.
const CABINS = [
  { cabin: "premium_economy", available: 7 },
  { cabin: "business", available: 0 },
  { cabin: "economy", available: 42 },
];
const ANSWER = JSON.stringify({ flightKey: KEY, cabins: CABINS });

const servers: Server[] = [];
const modules: TestingModule[] = [];
const asked: string[] = []; // every request engine got during the test

// Starts a server that plays engine and returns its base URL.
async function engine(listener: RequestListener): Promise<string> {
  const server = createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    listener(req, res);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

// An engine that answers every request with this status and body.
function answering(status: number, body: string, contentType = "application/json"): RequestListener {
  return (_req, res) => {
    res.writeHead(status, { "content-type": contentType });
    res.end(body);
  };
}

// The client as the app gets it: from EngineModule, configured by the environment.
async function clientOf(url: string, timeoutMs = 2_000): Promise<EngineClient> {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:5432/not_used_here");
  vi.stubEnv("ENGINE_URL", url);
  vi.stubEnv("ENGINE_TIMEOUT_MS", String(timeoutMs));
  const moduleRef = await Test.createTestingModule({
    imports: [ConfigModule.forRoot({ isGlobal: true, validationSchema: EnvSchema }), AppConfigModule, EngineModule],
  }).compile();
  modules.push(moduleRef);
  await moduleRef.init();
  return moduleRef.get<EngineClient>(ENGINE_CLIENT);
}

// What the call rejected with. A call that resolves fails the test.
async function failureOf(call: Promise<unknown>): Promise<Error> {
  const outcome = await call.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  if (!("error" in outcome)) throw new Error(`expected a rejection, got ${JSON.stringify(outcome.value)}`);
  expect(outcome.error).toBeInstanceOf(Error);
  return outcome.error as Error;
}

afterEach(async () => {
  for (const moduleRef of modules.splice(0)) await moduleRef.close();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  asked.length = 0;
  vi.unstubAllEnvs();
});

describe("engine answers by the contract", () => {
  it("asks GET /v1/flights/{flightKey}/availability once and returns the cabins in engine's order", async () => {
    const client = await clientOf(await engine(answering(200, ANSWER)));
    await expect(client.getAvailability(KEY)).resolves.toEqual(CABINS);
    expect(asked).toEqual([`GET /v1/flights/${KEY}/availability`]);
  });

  it("an empty list of cabins is an answer, not a failure", async () => {
    const client = await clientOf(await engine(answering(200, JSON.stringify({ flightKey: KEY, cabins: [] }))));
    await expect(client.getAvailability(KEY)).resolves.toEqual([]);
  });

  it("a new field in engine's answer is not a failure, and it does not get past the client", async () => {
    const body = { flightKey: KEY, asOf: "2026-11-01", cabins: [{ cabin: "economy", available: 42, held: 3 }] };
    const client = await clientOf(await engine(answering(200, JSON.stringify(body))));
    await expect(client.getAvailability(KEY)).resolves.toEqual([{ cabin: "economy", available: 42 }]);
  });

  it("ENGINE_URL may end with a slash", async () => {
    const client = await clientOf(`${await engine(answering(200, ANSWER))}/`);
    await expect(client.getAvailability(KEY)).resolves.toEqual(CABINS);
    expect(asked).toEqual([`GET /v1/flights/${KEY}/availability`]);
  });

  it("every call asks engine again: seats change, and an old answer is never reused", async () => {
    let seats = 0;
    const client = await clientOf(
      await engine((req, res) => {
        seats += 1;
        const body = JSON.stringify({ flightKey: KEY, cabins: [{ cabin: "economy", available: seats }] });
        answering(seats < 3 ? 200 : 503, body)(req, res);
      }),
    );
    await expect(client.getAvailability(KEY)).resolves.toEqual([{ cabin: "economy", available: 1 }]);
    await expect(client.getAvailability(KEY)).resolves.toEqual([{ cabin: "economy", available: 2 }]);
    expect(await failureOf(client.getAvailability(KEY))).toBeInstanceOf(EngineUnavailableError);
  });

  it("a slow answer within the deadline is an answer", async () => {
    const client = await clientOf(
      await engine((req, res) => {
        setTimeout(() => answering(200, ANSWER)(req, res), 300);
      }),
    );
    await expect(client.getAvailability(KEY)).resolves.toEqual(CABINS);
  });

  it("every call has its own deadline: a call after a pause longer than ENGINE_TIMEOUT_MS still works", async () => {
    const client = await clientOf(await engine(answering(200, ANSWER)), 600);
    await expect(client.getAvailability(KEY)).resolves.toEqual(CABINS);
    await sleep(800);
    await expect(client.getAvailability(KEY)).resolves.toEqual(CABINS);
  });

  it("calls at the same time do not share anything: one hangs, the other gets its seats", async () => {
    const hanging = "Q7-404-2026-11-02";
    const client = await clientOf(
      await engine((req, res) => {
        if (!req.url?.includes(hanging)) answering(200, ANSWER)(req, res);
      }),
      600,
    );
    const first = failureOf(client.getAvailability(hanging));
    await expect(client.getAvailability(KEY)).resolves.toEqual(CABINS);
    expect(await first).toBeInstanceOf(EngineUnavailableError);
  });
});

describe("engine cannot answer: EngineUnavailableError, the page shows the flight without seats", () => {
  it.each([500, 502, 503, 504])("%i: engine failed, and it is asked only once", async (status) => {
    const client = await clientOf(await engine(answering(status, "")));
    const error = await failureOf(client.getAvailability(KEY));
    expect(error).toBeInstanceOf(EngineUnavailableError);
    expect(error.message).toContain(String(status));
    expect(asked).toHaveLength(1);
  });

  it("404: core has the flight, engine does not know it yet", async () => {
    const client = await clientOf(await engine(answering(404, "")));
    const error = await failureOf(client.getAvailability(KEY));
    expect(error).toBeInstanceOf(EngineUnavailableError);
    expect(error.message).toContain("404");
  });

  // localhost is two addresses, 127.0.0.1 and ::1: the reason must survive there as well.
  it.each(["127.0.0.1", "localhost"])("refused connection at %s: the message names the reason", async (host) => {
    const url = new URL(await engine(answering(200, ANSWER)));
    const server = servers.pop();
    await new Promise((resolve) => server?.close(resolve)); // nobody listens on this port any more
    const client = await clientOf(`http://${host}:${url.port}`);
    const error = await failureOf(client.getAvailability(KEY));
    expect(error).toBeInstanceOf(EngineUnavailableError);
    expect(error.message).toMatch(/ECONNREFUSED|refused/i);
    expect(error.cause).toBeInstanceOf(Error); // the original error is not lost
  });

  it("engine drops the connection without an answer", async () => {
    const client = await clientOf(await engine((req) => req.socket.destroy()));
    const error = await failureOf(client.getAvailability(KEY));
    expect(error).toBeInstanceOf(EngineUnavailableError);
    expect(error.cause).toBeInstanceOf(Error);
  });

  // Each listener hangs in its own way. ENGINE_TIMEOUT_MS is 300: the call must be over well before a second.
  it.each<[string, RequestListener]>([
    ["before the headers", () => undefined],
    [
      "in the middle of the body",
      (_req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.write('{"flightKey":"Q7-123-2026-11-02","cabins":[');
      },
    ],
    [
      "dripping a space now and then",
      (_req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        const drip = setInterval(() => res.write(" "), 50);
        res.on("close", () => clearInterval(drip));
      },
    ],
  ])("engine hangs %s: the client gives up after ENGINE_TIMEOUT_MS and does not ask again", async (_case, listener) => {
    const client = await clientOf(await engine(listener), 300);
    const started = performance.now();
    const error = await failureOf(client.getAvailability(KEY));
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(error).toBeInstanceOf(EngineUnavailableError);
    expect(error.message).toMatch(/time(d )?out|abort/i);
    expect(error.cause).toBeInstanceOf(Error);
    expect(asked).toHaveLength(1);
  });

  it.each([
    ["a JSON cut short", '{"flightKey":"Q7-123-2026-11-02","cabins":[{"cabin":"eco'],
    ["an HTML page of a proxy", "<html><body>Service is starting</body></html>"],
    ["an empty body", ""],
    ["null", "null"],
  ])("200 with %s: not seats made of garbage", async (_case, body) => {
    const client = await clientOf(await engine(answering(200, body)));
    const error = await failureOf(client.getAvailability(KEY));
    expect(error).toBeInstanceOf(EngineUnavailableError);
    expect(error.message).not.toBe("");
  });

  // The message names the field: the log of the flights service prints the message only, not the cause.
  it.each([
    ["no flightKey", "flightKey", { cabins: CABINS }],
    ["no cabins", "cabins", { flightKey: KEY }],
    ["cabins that are not a list", "cabins", { flightKey: KEY, cabins: { economy: 42 } }],
    ["a cabin without a name", "cabin", { flightKey: KEY, cabins: [{ available: 42 }] }],
    ["seats as a string", "available", { flightKey: KEY, cabins: [{ cabin: "economy", available: "42" }] }],
    ["negative seats", "available", { flightKey: KEY, cabins: [{ cabin: "economy", available: -1 }] }],
    ["half a seat", "available", { flightKey: KEY, cabins: [{ cabin: "economy", available: 1.5 }] }],
  ])("200 with %s: the message names %s", async (_case, field, body) => {
    const client = await clientOf(await engine(answering(200, JSON.stringify(body))));
    const error = await failureOf(client.getAvailability(KEY));
    expect(error).toBeInstanceOf(EngineUnavailableError);
    expect(error.message).toContain(field);
  });
});

describe("engine rejects the request itself: a bug, not an outage", () => {
  it.each([400, 401, 403, 409, 422])("%i: an Error that core does not forgive", async (status) => {
    const client = await clientOf(await engine(answering(status, "")));
    const error = await failureOf(client.getAvailability(KEY));
    expect(error).not.toBeInstanceOf(EngineUnavailableError);
    expect(error.message).toContain(String(status));
  });
});

describe("environment schema: ENGINE_URL and ENGINE_TIMEOUT_MS", () => {
  const DATABASE_URL = "postgresql://user:password@localhost:5432/interline_core";

  it("fills in the defaults: engine on this machine, 2 seconds", () => {
    expect(EnvSchema.parse({ DATABASE_URL })).toMatchObject({
      ENGINE_URL: "http://127.0.0.1:8080",
      ENGINE_TIMEOUT_MS: 2_000,
    });
  });

  it.each(["1", "4000"])("accepts the edge ENGINE_TIMEOUT_MS=%j", (ms) => {
    expect(EnvSchema.parse({ DATABASE_URL, ENGINE_TIMEOUT_MS: ms })).toMatchObject({ ENGINE_TIMEOUT_MS: Number(ms) });
  });

  it("turns the timeout string into a number and takes https", () => {
    const env = { DATABASE_URL, ENGINE_URL: "https://engine.internal", ENGINE_TIMEOUT_MS: "750" };
    expect(EnvSchema.parse(env)).toMatchObject({ ENGINE_URL: "https://engine.internal", ENGINE_TIMEOUT_MS: 750 });
  });

  it.each(["", "engine:8080", "127.0.0.1:8080", "ftp://127.0.0.1"])("rejects ENGINE_URL=%j", (url) => {
    expect(EnvSchema.safeParse({ DATABASE_URL, ENGINE_URL: url }).success).toBe(false);
  });

  // web waits for core 5 seconds: core must give up on engine earlier, so 4000 is the ceiling.
  it.each(["", "0", "-1", "1.5", "abc", "4001", "10000"])("rejects ENGINE_TIMEOUT_MS=%j", (ms) => {
    expect(EnvSchema.safeParse({ DATABASE_URL, ENGINE_TIMEOUT_MS: ms }).success).toBe(false);
  });
});

describe("types of the contract (checked by tsc)", () => {
  it("@interline/contracts/engine holds the types generated from engine.yaml", () => {
    expectTypeOf<components["schemas"]["FlightAvailability"]>().toEqualTypeOf<{
      flightKey: string;
      cabins: { cabin: string; available: number }[];
    }>();
    expectTypeOf<keyof paths>().toEqualTypeOf<"/v1/flights/{flightKey}/availability">();
  });
});
