// Acceptance tests for the Nest lesson 3 project stage (validated config, graceful shutdown,
// 5xx errors that keep their status and hide their text) — apps/core.
// Prisma lesson 1 version: FlightsService reads the database now, so the HTTP contract part
// replaces it with an echo stub, and every env example carries a DATABASE_URL.
// Walking skeleton part 1 version: the flight routes live under /v1, /health stays at the root.
// Copy this file over apps/core/src/acceptance.test.ts and do not edit it.
// `pnpm test` runs it; `pnpm typecheck` checks the expectTypeOf lines (tsc checks them, not Vitest).
// The HTTP part uses supertest, which listens on a random local port.
import "reflect-metadata";
import { inspect } from "node:util";
import type { ParseFlightKeyResult } from "@interline/contracts";
import {
  Controller,
  Get,
  HttpException,
  Injectable,
  InternalServerErrorException,
  Logger,
  Module,
  Res,
  ServiceUnavailableException,
  type PipeTransform,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Response } from "express";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, expectTypeOf, it, vi } from "vitest";
import { AppModule } from "./app.module.ts";
import { EnvSchema } from "./config/env.schema.ts";
import { FlightsController } from "./flights/flights.controller.ts";
import { FlightsService } from "./flights/flights.service.ts";
import { InvalidFlightKeyError } from "./flights/invalid-flight-key.error.ts";
import { ParseFlightKeyPipe } from "./flights/parse-flight-key.pipe.ts";
import { ShutdownLogger } from "./shutdown-logger.service.ts";

// Calls fn and returns what it threw; fails the test if nothing was thrown.
function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to throw, but it returned");
}

// A route that fails the way a real bug does: a plain Error whose message must not reach the client.
@Controller("boom")
class BoomController {
  @Get()
  explode(): never {
    throw new Error("db password is hunter2");
  }

  @Get("unavailable")
  unavailable(): never {
    throw new ServiceUnavailableException("redis at 10.0.0.7:6379 is down");
  }

  @Get("cause")
  withCause(): never {
    throw new InternalServerErrorException("db failed", { cause: new Error("inner: db down") });
  }

  @Get("object")
  thrownObject(): never {
    // eslint-disable-next-line @typescript-eslint/only-throw-error -- a library can throw anything
    throw { code: "E_BOOM" };
  }

  @Get("partial")
  partial(@Res() res: Response): never {
    res.write("first chunk"); // the response has started: the filter cannot answer any more
    throw new Error("failed after the first chunk");
  }
}

// What the filter sent to Nest's Logger, as one string.
function spyOnErrorLog(): () => string {
  const onInstance = vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
  const onStatic = vi.spyOn(Logger, "error").mockImplementation(() => undefined);
  return () =>
    [...onInstance.mock.calls, ...onStatic.mock.calls]
      .flat()
      .map((arg) => (typeof arg === "string" ? arg : inspect(arg)))
      .join("\n");
}

describe("dependency injection metadata (no HTTP)", () => {
  it("FlightsController's constructor metadata references FlightsService", () => {
    // `import type { FlightsService }` would leave Function here and Nest could not inject it.
    const paramTypes: unknown = Reflect.getMetadata("design:paramtypes", FlightsController);
    expect(paramTypes).toEqual([FlightsService]);
  });

  it("AppModule compiles and FlightsService is registered", async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    expect(moduleRef.get(FlightsService)).toBeInstanceOf(FlightsService);
    await moduleRef.close();
  });
});

describe("ParseFlightKeyPipe and InvalidFlightKeyError (no HTTP)", () => {
  // Called through the PipeTransform interface, the way Nest calls it: transform(value, metadata).
  const pipe: PipeTransform<string, unknown> = new ParseFlightKeyPipe();

  it("returns the parsed parts of a valid key, without the ok tag", () => {
    const parsed = pipe.transform("Q7-123-2026-11-02", { type: "param", data: "key" });
    expect(parsed).toEqual({ key: "Q7-123-2026-11-02", airline: "Q7", number: 123, date: "2026-11-02" });
  });

  it("types come from @interline/contracts: FlightKey brand kept, error kinds reused (checked by tsc)", () => {
    expectTypeOf<ReturnType<ParseFlightKeyPipe["transform"]>>().toEqualTypeOf<
      Omit<Extract<ParseFlightKeyResult, { ok: true }>, "ok">
    >();
    expectTypeOf<InvalidFlightKeyError["kind"]>().toEqualTypeOf<Extract<ParseFlightKeyResult, { ok: false }>["error"]>();
  });

  it("throws a plain domain error for a bad key: an Error that knows nothing about HTTP", () => {
    const error = thrownBy(() => pipe.transform("garbage", { type: "param", data: "key" }));
    expect(error).toBeInstanceOf(InvalidFlightKeyError);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(HttpException);
    expect(error).toMatchObject({ name: "InvalidFlightKeyError", kind: "format", input: "garbage" });
  });
});

// The HTTP contract of lesson 2 without a database: the service echoes the parsed key.
// What the real service reads from Postgres is checked in db.acceptance.test.ts.
const echoFlights = { findByKey: (parsed: unknown) => Promise.resolve(parsed) };

describe("HTTP contract", () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(FlightsService)
      .useValue(echoFlights)
      .compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("GET /health returns 200 { status: 'ok' }", async () => {
    const res = await request(app.getHttpServer()).get("/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
  });

  it("GET /v1/flights/:key returns the parsed key as JSON", async () => {
    const res = await request(app.getHttpServer()).get("/v1/flights/Q7-123-2026-11-02");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^application\/json/);
    expect(res.body).toEqual({ key: "Q7-123-2026-11-02", airline: "Q7", number: 123, date: "2026-11-02" });
  });

  it("decodes the path parameter before parsing it", async () => {
    const res = await request(app.getHttpServer()).get("/v1/flights/Q7%2D123%2D2026%2D11%2D02");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ key: "Q7-123-2026-11-02", airline: "Q7", number: 123, date: "2026-11-02" });
  });

  it("the raw path parameter goes through ParseFlightKeyPipe", async () => {
    const transform = vi.spyOn(ParseFlightKeyPipe.prototype, "transform");
    const res = await request(app.getHttpServer()).get("/v1/flights/Q7-123-2026-11-02");
    expect(res.status).toBe(200);
    expect(transform).toHaveBeenCalledWith("Q7-123-2026-11-02", expect.objectContaining({ type: "param", data: "key" }));
  });

  it.each([
    ["aa-1-2026-11-02", "airline"],
    ["AA-0123-2026-11-02", "number"],
    ["AA-1-2026-02-30", "date"],
    ["garbage", "format"],
  ])("GET /v1/flights/%s returns a 400 invalid-flight-key problem with error '%s'", async (key, error) => {
    const res = await request(app.getHttpServer()).get(`/v1/flights/${key}`);
    expect(res.status).toBe(400);
    expect(res.headers["content-type"]).toMatch(/^application\/problem\+json/);
    // Matchers are typed `any`; parking one in an `unknown` keeps typed lint (no-unsafe-assignment) quiet.
    const detail: unknown = expect.stringMatching(new RegExp(error, "i")); // a sentence that names the broken part
    expect(res.body).toEqual({
      type: "/problems/invalid-flight-key",
      title: "Invalid flight key",
      status: 400,
      detail,
      instance: `/v1/flights/${key}`,
      error,
    });
  });

  it("an unknown route is a 404 problem, not Nest's default body", async () => {
    const res = await request(app.getHttpServer()).get("/airports");
    expect(res.status).toBe(404);
    expect(res.headers["content-type"]).toMatch(/^application\/problem\+json/);
    expect(res.body).not.toHaveProperty("statusCode");
    const detail: unknown = expect.any(String); // the message Nest put into its NotFoundException
    expect(res.body).toEqual({
      type: "about:blank",
      title: "Not Found",
      status: 404,
      detail,
      instance: "/airports",
    });
  });

  it("a path parameter that is not valid percent-encoding is a 400 problem", async () => {
    const res = await request(app.getHttpServer()).get("/v1/flights/%ZZ");
    expect(res.status).toBe(400);
    expect(res.headers["content-type"]).toMatch(/^application\/problem\+json/);
    const detail: unknown = expect.any(String); // Express's "Failed to decode param ..."
    expect(res.body).toEqual({
      type: "about:blank",
      title: "Bad Request",
      status: 400,
      detail,
      instance: "/v1/flights/%ZZ",
    });
  });
});

describe("unexpected errors", () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
      controllers: [BoomController],
    }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("an unexpected error is a 500 problem that does not leak its message", async () => {
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined); // keep the output quiet
    vi.spyOn(Logger, "error").mockImplementation(() => undefined);
    const res = await request(app.getHttpServer()).get("/boom");
    expect(res.status).toBe(500);
    expect(res.headers["content-type"]).toMatch(/^application\/problem\+json/);
    expect(res.text).not.toContain("hunter2");
    expect(res.body).toEqual({
      type: "about:blank",
      title: "Internal Server Error",
      status: 500,
      instance: "/boom",
    });
  });

  it("the unexpected error is logged with its stack through Nest's Logger", async () => {
    // Either style counts: new Logger(...).error(...) or the static Logger.error(...).
    const logged = spyOnErrorLog();
    await request(app.getHttpServer()).get("/boom");
    expect(logged()).toContain("db password is hunter2");
    expect(logged()).toContain("acceptance.test.ts"); // a stack frame of BoomController.explode, not only the message
  });

  it("a 5xx HttpException keeps its status and hides its text", async () => {
    vi.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
    vi.spyOn(Logger, "error").mockImplementation(() => undefined);
    const res = await request(app.getHttpServer()).get("/boom/unavailable");
    expect(res.status).toBe(503);
    expect(res.headers["content-type"]).toMatch(/^application\/problem\+json/);
    expect(res.text).not.toContain("10.0.0.7");
    expect(res.body).toEqual({
      type: "about:blank",
      title: "Service Unavailable",
      status: 503,
      instance: "/boom/unavailable",
    });
  });

  it("a 5xx HttpException reaches the log", async () => {
    const logged = spyOnErrorLog();
    await request(app.getHttpServer()).get("/boom/unavailable");
    expect(logged()).toContain("redis at 10.0.0.7:6379 is down");
  });

  it("the cause of an error reaches the log, not the client", async () => {
    const logged = spyOnErrorLog();
    const res = await request(app.getHttpServer()).get("/boom/cause");
    expect(res.status).toBe(500);
    expect(res.text).not.toContain("db failed");
    expect(res.text).not.toContain("inner: db down");
    expect(logged()).toContain("inner: db down");
  });

  it("a thrown non-Error reaches the log with its fields", async () => {
    const logged = spyOnErrorLog();
    const res = await request(app.getHttpServer()).get("/boom/object");
    expect(res.status).toBe(500);
    expect(res.text).not.toContain("E_BOOM");
    expect(logged()).toContain("E_BOOM");
  });

  it("the error is logged even when the response has already started", async () => {
    const logged = spyOnErrorLog();
    await request(app.getHttpServer())
      .get("/boom/partial")
      .catch(() => undefined); // the connection is cut: that is expected
    expect(logged()).toContain("failed after the first chunk");
  });
});

describe("environment schema (no HTTP)", () => {
  // Every example carries a valid DATABASE_URL: a case must fail because of the field it is about.
  const DATABASE_URL = "postgresql://user:password@localhost:5432/interline_core";

  it("fills in the defaults: PORT is the number 3000, NODE_ENV is development", () => {
    expect(EnvSchema.parse({ DATABASE_URL })).toMatchObject({ PORT: 3000, NODE_ENV: "development" });
  });

  it("turns the PORT string into a number", () => {
    expect(EnvSchema.parse({ PORT: "8080", DATABASE_URL })).toMatchObject({ PORT: 8080 });
  });

  it.each(["abc", "", "0", "70000", "1.5"])("rejects PORT=%j", (port) => {
    expect(EnvSchema.safeParse({ PORT: port, DATABASE_URL }).success).toBe(false);
  });

  it("rejects an unknown NODE_ENV", () => {
    expect(EnvSchema.safeParse({ NODE_ENV: "prod", DATABASE_URL }).success).toBe(false);
  });

  it.each([
    ["missing", {}],
    ["not a URL", { DATABASE_URL: "localhost:5432" }],
    ["a URL of another database", { DATABASE_URL: "mysql://user:password@localhost:3306/interline_core" }],
  ])("rejects DATABASE_URL: %s", (_case, env) => {
    expect(EnvSchema.safeParse(env).success).toBe(false);
  });

  it("accepts both Postgres URL schemes: postgres:// and postgresql://", () => {
    expect(EnvSchema.safeParse({ DATABASE_URL: "postgres://user:password@localhost:5432/interline_core" }).success).toBe(true);
    expect(EnvSchema.safeParse({ DATABASE_URL }).success).toBe(true);
  });
});

describe("configuration in the app", () => {
  // Imports nothing: it sees ConfigService only if ConfigModule is global.
  @Injectable()
  class NeedsConfig {
    readonly config: ConfigService;

    constructor(config: ConfigService) {
      this.config = config;
    }
  }

  @Module({ providers: [NeedsConfig] })
  class FeatureModule {}

  it("ConfigService is visible in a module that does not import ConfigModule", async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule, FeatureModule] }).compile();
    expect(moduleRef.get(NeedsConfig, { strict: false }).config).toBeInstanceOf(ConfigService);
    await moduleRef.close();
  });

  it("PORT from ConfigService is a number, not the string from the environment", async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    expect(typeof moduleRef.get(ConfigService, { strict: false }).get<unknown>("PORT")).toBe("number");
    await moduleRef.close();
  });
});

describe("graceful shutdown", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("ShutdownLogger is registered and logs when the app closes", async () => {
    // Either style counts: new Logger(...).log(...) or the static Logger.log(...).
    const onLog = vi.spyOn(Logger.prototype, "log").mockImplementation(() => undefined);
    const onStaticLog = vi.spyOn(Logger, "log").mockImplementation(() => undefined);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    expect(moduleRef.get(ShutdownLogger, { strict: false })).toBeInstanceOf(ShutdownLogger);
    const app = moduleRef.createNestApplication<NestExpressApplication>();
    await app.init();
    await app.close();
    const logged = [...onLog.mock.calls, ...onStaticLog.mock.calls].flat().map(String).join("\n");
    expect(logged).toContain("Shutting down");
  });
});
