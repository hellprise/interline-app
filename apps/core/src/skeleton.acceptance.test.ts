// Acceptance tests for the walking skeleton, parts 1 and 2 — apps/core.
// Copy this file to apps/core/src/skeleton.acceptance.test.ts and do not edit it.
// GET /v1/flights/:key answers with the flight and its seats. Core asks engine for the seats through
// the EngineClient port. The first block puts a fake behind the ENGINE_CLIENT token; the second starts a real
// HTTP server that plays engine and lets the app ask it over HTTP, configured by ENGINE_URL.
// Like db.acceptance.test.ts, it needs a running Postgres and DATABASE_URL: the file creates its own
// database, applies prisma/migrations, seeds one flight, starts the app on it and drops it at the end.
// `pnpm typecheck` checks the expectTypeOf lines (tsc checks them, not Vitest).
import "reflect-metadata";
import { spawnSync } from "node:child_process";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Availability, CabinSeats, FlightJson } from "@interline/contracts";
import { Logger, type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Client, escapeIdentifier } from "pg";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, expectTypeOf, it, vi } from "vitest";
import { ENGINE_CLIENT, EngineUnavailableError, type EngineClient } from "./engine/engine-client.ts";
import type { FlightsService } from "./flights/flights.service.ts";

const coreDir = join(import.meta.dirname, "..");
const prismaCli = join(coreDir, "node_modules", ".bin", "prisma");
const dbName = `core_skeleton_test_${process.pid}_${Date.now()}`;

let testUrl = "";
let admin: Client | undefined; // on the server's "postgres" database: creates and drops the test database

// The engine of the second block: each test says how it answers.
const silent: RequestListener = () => undefined;
let engineAnswers: RequestListener = silent;
const asked: string[] = [];
const engine = createServer((req, res) => {
  asked.push(`${req.method} ${req.url}`);
  engineAnswers(req, res);
});

// The same server and credentials as DATABASE_URL, another database.
function withDatabase(url: string, name: string): string {
  const next = new URL(url);
  next.pathname = `/${name}`;
  return next.toString();
}

async function connect(url: string): Promise<Client> {
  const client = new Client({ connectionString: url });
  try {
    await client.connect();
  } catch (error) {
    const where = new URL(url).host;
    throw new Error(`cannot connect to Postgres at ${where}: is it running? (docker compose up -d --wait)`, {
      cause: error,
    });
  }
  return client;
}

beforeAll(async () => {
  const baseUrl = process.env["DATABASE_URL"];
  if (!baseUrl) {
    throw new Error("DATABASE_URL is not set: start Postgres (docker compose up -d --wait) and create apps/core/.env");
  }
  testUrl = withDatabase(baseUrl, dbName);
  admin = await connect(withDatabase(baseUrl, "postgres"));
  await admin.query(`CREATE DATABASE ${escapeIdentifier(dbName)}`);

  const deploy = spawnSync(prismaCli, ["migrate", "deploy"], {
    cwd: coreDir,
    env: { ...process.env, DATABASE_URL: testUrl },
    encoding: "utf8",
  });
  if (deploy.status !== 0) {
    throw new Error(`prisma migrate deploy failed:\n${deploy.stdout}\n${deploy.stderr}`);
  }

  const db = await connect(testUrl);
  try {
    await db.query("INSERT INTO airlines (code, name) VALUES ('Q7', 'Interline Air')");
    await db.query("INSERT INTO airports (iata, name, country) VALUES ('LIS', 'Lisbon', 'PT'), ('MAD', 'Madrid', 'ES')");
    await db.query(
      `INSERT INTO flights (flight_key, airline_code, flight_number, dep_airport, arr_airport, dep_time_utc, arr_time_utc)
       VALUES ('Q7-123-2026-11-02', 'Q7', 123, 'LIS', 'MAD', '2026-11-02T08:00:00Z', '2026-11-02T09:30:00Z')`,
    );
  } finally {
    await db.end();
  }
  await new Promise<void>((resolve) => engine.listen(0, "127.0.0.1", resolve));
  // ConfigModule reads the environment when app.module.ts is evaluated: AppModule is imported after this.
  vi.stubEnv("DATABASE_URL", testUrl);
  vi.stubEnv("ENGINE_URL", `http://127.0.0.1:${(engine.address() as AddressInfo).port}`);
  vi.stubEnv("ENGINE_TIMEOUT_MS", "300");
}, 60_000);

afterAll(async () => {
  vi.unstubAllEnvs();
  engine.closeAllConnections();
  await new Promise((resolve) => engine.close(resolve));
  if (admin !== undefined) {
    await admin.query(`DROP DATABASE IF EXISTS ${escapeIdentifier(dbName)} WITH (FORCE)`);
    await admin.end();
  }
});

// The flight of the seed, as core sends it — everything except the seats.
const flightWithoutSeats = {
  key: "Q7-123-2026-11-02",
  number: 123,
  departure: "2026-11-02T08:00:00.000Z",
  arrival: "2026-11-02T09:30:00.000Z",
  airline: { code: "Q7", name: "Interline Air" },
  from: { iata: "LIS", name: "Lisbon", country: "PT" },
  to: { iata: "MAD", name: "Madrid", country: "ES" },
};

// Engine's answer, sorted by cabin the way engine sorts it. A sold-out cabin is 0, not missing.
const cabins: CabinSeats[] = [
  { cabin: "business", available: 0 },
  { cabin: "economy", available: 42 },
];

describe("GET /v1/flights/:key with engine behind the EngineClient port", () => {
  // The fake engine: each test says what it answers.
  const getAvailability = vi.fn<EngineClient["getAvailability"]>();
  const fakeEngine: EngineClient = { getAvailability };
  let app: INestApplication | undefined;

  function server() {
    if (app === undefined) throw new Error("the app did not start: see the error of beforeAll");
    return app.getHttpServer() as Parameters<typeof request>[0];
  }

  beforeAll(async () => {
    const { AppModule } = await import("./app.module.ts");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(ENGINE_CLIENT)
      .useValue(fakeEngine)
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  }, 30_000);

  afterAll(async () => {
    await app?.close();
  });

  afterEach(() => {
    getAvailability.mockReset();
    vi.restoreAllMocks();
  });

  it("engine answers: 200 with the flight and availability { status: 'ok', cabins } as engine sent them", async () => {
    getAvailability.mockResolvedValueOnce(cabins);
    const res = await request(server()).get("/v1/flights/Q7-123-2026-11-02");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^application\/json/);
    expect(res.body).toEqual({ ...flightWithoutSeats, availability: { status: "ok", cabins } });
    expect(getAvailability).toHaveBeenCalledTimes(1);
    expect(getAvailability).toHaveBeenCalledWith("Q7-123-2026-11-02");
  });

  it("engine is unavailable: still 200 with the flight, availability { status: 'unavailable' }", async () => {
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined); // keep the output quiet
    getAvailability.mockRejectedValueOnce(new EngineUnavailableError("engine did not answer in 2 s"));
    const res = await request(server()).get("/v1/flights/Q7-123-2026-11-02");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ...flightWithoutSeats, availability: { status: "unavailable" } });
  });

  it("any other failure of the client is a bug: 500 problem, its message does not leak", async () => {
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    vi.spyOn(Logger, "error").mockImplementation(() => undefined);
    getAvailability.mockRejectedValueOnce(new TypeError("Cannot read properties of undefined (reading 'cabins')"));
    const res = await request(server()).get("/v1/flights/Q7-123-2026-11-02");
    expect(res.status).toBe(500);
    expect(res.headers["content-type"]).toMatch(/^application\/problem\+json/);
    expect(res.text).not.toContain("reading 'cabins'");
  });

  it("a flight that is not in the schedule is a 404 problem, and engine is not asked", async () => {
    const res = await request(server()).get("/v1/flights/Q7-999-2026-11-02");
    expect(res.status).toBe(404);
    expect(res.headers["content-type"]).toMatch(/^application\/problem\+json/);
    expect(getAvailability).not.toHaveBeenCalled();
  });

  it("a bad key is a 400 problem, and engine is not asked", async () => {
    const res = await request(server()).get("/v1/flights/garbage");
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ type: "/problems/invalid-flight-key", error: "format" });
    expect(getAvailability).not.toHaveBeenCalled();
  });

  it("the old path without /v1 is gone: a 404 problem, not the flight", async () => {
    const res = await request(server()).get("/flights/Q7-123-2026-11-02");
    expect(res.status).toBe(404);
    expect(res.headers["content-type"]).toMatch(/^application\/problem\+json/);
    expect(res.body).toMatchObject({ status: 404, instance: "/flights/Q7-123-2026-11-02" });
  });

  it("/health stays outside /v1: it belongs to the deployment, not to the API version", async () => {
    expect((await request(server()).get("/health")).status).toBe(200);
    expect((await request(server()).get("/v1/health")).status).toBe(404);
  });
});

describe("GET /v1/flights/:key with engine over HTTP, nothing overridden", () => {
  let app: INestApplication | undefined;

  function server() {
    if (app === undefined) throw new Error("the app did not start: see the error of beforeAll");
    return app.getHttpServer() as Parameters<typeof request>[0];
  }

  function json(status: number, body: unknown): RequestListener {
    return (_req, res) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
  }

  beforeAll(async () => {
    const { AppModule } = await import("./app.module.ts");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  }, 30_000);

  afterAll(async () => {
    await app?.close();
  });

  afterEach(() => {
    engineAnswers = silent;
    asked.length = 0;
    vi.restoreAllMocks();
  });

  it("engine answers: the seats of the page come from engine", async () => {
    engineAnswers = json(200, { flightKey: "Q7-123-2026-11-02", cabins });
    const res = await request(server()).get("/v1/flights/Q7-123-2026-11-02");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ...flightWithoutSeats, availability: { status: "ok", cabins } });
    expect(asked).toEqual(["GET /v1/flights/Q7-123-2026-11-02/availability"]);
  });

  it("engine fails with 503: 200 with the flight, seats unavailable, one warning with the key and the status", async () => {
    const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    engineAnswers = json(503, {});
    const res = await request(server()).get("/v1/flights/Q7-123-2026-11-02");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ...flightWithoutSeats, availability: { status: "unavailable" } });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("Q7-123-2026-11-02");
    expect(String(warn.mock.calls[0]?.[0])).toContain("503");
  });

  it("engine hangs: core does not wait longer than ENGINE_TIMEOUT_MS and answers with the flight", async () => {
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    const started = performance.now();
    const res = await request(server()).get("/v1/flights/Q7-123-2026-11-02");
    expect(performance.now() - started).toBeLessThan(2_500);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ...flightWithoutSeats, availability: { status: "unavailable" } });
  });

  it("engine does not know the flight: 200 with the flight, seats unavailable — not a 404", async () => {
    vi.spyOn(Logger.prototype, "warn").mockImplementation(() => undefined);
    engineAnswers = json(404, {});
    const res = await request(server()).get("/v1/flights/Q7-123-2026-11-02");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ...flightWithoutSeats, availability: { status: "unavailable" } });
  });

  it("engine rejects the request with 400: a 500 problem, the details stay in the log", async () => {
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    vi.spyOn(Logger, "error").mockImplementation(() => undefined);
    engineAnswers = json(400, {});
    const res = await request(server()).get("/v1/flights/Q7-123-2026-11-02");
    expect(res.status).toBe(500);
    expect(res.headers["content-type"]).toMatch(/^application\/problem\+json/);
    expect(res.text).not.toContain("engine");
  });

  it("no flight and a bad key: engine is not asked", async () => {
    expect((await request(server()).get("/v1/flights/Q7-999-2026-11-02")).status).toBe(404);
    expect((await request(server()).get("/v1/flights/garbage")).status).toBe(400);
    expect(asked).toEqual([]);
  });
});

describe("EngineUnavailableError", () => {
  it("is a plain Error with its own name: core forgives it and nothing else", () => {
    const error = new EngineUnavailableError("engine is down");
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("EngineUnavailableError");
    expect(error.message).toBe("engine is down");
  });
});

describe("one contract for core and web (checked by tsc)", () => {
  it("FlightsService returns FlightJson from @interline/contracts; Availability has exactly two states", () => {
    expectTypeOf<Awaited<ReturnType<FlightsService["findByKey"]>>>().toEqualTypeOf<FlightJson | null>();
    expectTypeOf<Availability>().toEqualTypeOf<
      { status: "ok"; cabins: { cabin: string; available: number }[] } | { status: "unavailable" }
    >();
    expectTypeOf<FlightJson["departure"]>().toEqualTypeOf<string>(); // JSON has no Date
    expectTypeOf<EngineClient["getAvailability"]>().toEqualTypeOf<(flightKey: string) => Promise<CabinSeats[]>>();
  });
});
