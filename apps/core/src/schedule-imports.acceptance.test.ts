// Acceptance tests for the Prisma lesson 2 project stage (schedule import through staging) — apps/core.
// Walking skeleton part 1 version: GET /flights/:key moved to /v1/flights/:key.
// Walking skeleton part 2 version: core has a real engine client, so ENGINE_URL points at a closed port.
// Copy this file to apps/core/src/schedule-imports.acceptance.test.ts and do not edit it.
// It needs a running Postgres and DATABASE_URL pointing at it: apps/core/.env locally, the job env in CI.
// The file creates its own database on that server, applies prisma/migrations with `prisma migrate deploy`,
// starts the app on it and drops it at the end. Your dev database is never touched.
// The tests run in order and share one database: each describe builds on what the previous ones left.
import "reflect-metadata";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Client, escapeIdentifier, type QueryResultRow } from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const coreDir = join(import.meta.dirname, "..");
const prismaCli = join(coreDir, "node_modules", ".bin", "prisma");
const dbName = `core_import_test_${process.pid}_${Date.now()}`;

let testUrl = "";
let admin: Client | undefined; // on the server's "postgres" database: creates and drops the test database
let db: Client | undefined; // on the test database: seeds rows and checks them with plain SQL
let app: INestApplication | undefined;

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
    throw new Error(`cannot connect to Postgres at ${new URL(url).host}: is it running? (docker compose up -d --wait)`, {
      cause: error,
    });
  }
  return client;
}

async function sql<Row extends QueryResultRow>(text: string, values: unknown[] = []): Promise<Row[]> {
  if (db === undefined) throw new Error("the test database is not ready: see the error of beforeAll");
  return (await db.query<Row>(text, values)).rows;
}

function server() {
  if (app === undefined) throw new Error("the app did not start: see the error of beforeAll");
  return app.getHttpServer() as Parameters<typeof request>[0];
}

// What the endpoints answer with. Bodies are typed here, so the checks below read like the contract.
interface ImportBody {
  id: number;
  status: string;
  rows: number;
  valid: number;
  invalid: { line: number; errors: string[] }[];
  diff: { added: number; changed: number; cancelled: number };
}

interface ProblemBody {
  status: number;
  detail?: string;
}

const HEADER = "flight_key,airline_code,flight_number,dep_airport,arr_airport,dep_time_utc,arr_time_utc";

// One CSV line: Q7, flight `number`, on 2026-11-02, times as HH:MM UTC.
function line(number: number, from: string, to: string, dep: string, arr: string): string {
  return `Q7-${number}-2026-11-02,Q7,${number},${from},${to},2026-11-02T${dep}:00Z,2026-11-02T${arr}:00Z`;
}

function csv(...lines: string[]): string {
  return [HEADER, ...lines].join("\n") + "\n";
}

function upload(body: string) {
  return request(server()).post("/v1/schedule-imports").set("Content-Type", "text/csv").send(body);
}

function publish(id: number | string) {
  return request(server()).post(`/v1/schedule-imports/${id}/publish`);
}

// The live schedule, as plain rows: what GET /v1/flights/:key reads from.
async function schedule(): Promise<string[]> {
  const rows = await sql<{ row: string }>(
    `SELECT concat_ws(' ', flight_key, dep_airport, arr_airport,
                      to_char(dep_time_utc AT TIME ZONE 'UTC', 'HH24:MI'),
                      to_char(arr_time_utc AT TIME ZONE 'UTC', 'HH24:MI')) AS row
     FROM flights ORDER BY flight_key`,
  );
  return rows.map((r) => r.row);
}

async function statusOf(id: number): Promise<string | undefined> {
  const [row] = await sql<{ status: string }>("SELECT status::text AS status FROM schedule_imports WHERE id = $1", [id]);
  return row?.status;
}

async function lastImport(): Promise<{ id: number; status: string }> {
  const [row] = await sql<{ id: number; status: string }>(
    "SELECT id, status::text AS status FROM schedule_imports ORDER BY id DESC LIMIT 1",
  );
  if (row === undefined) throw new Error("no row in schedule_imports: the import did not create one");
  return row;
}

// The schedule the database starts with: three flights of Q7 on 2026-11-02.
const START = [
  "Q7-123-2026-11-02 LIS MAD 08:00 09:30",
  "Q7-124-2026-11-02 MAD LIS 11:00 12:30",
  "Q7-125-2026-11-02 LIS OPO 14:00 15:00",
];

// The file of the first import: 123 is the same, 124 moves by 30 minutes, 126 and 127 are new,
// 125 is not in the file — so it is cancelled. Line 6 has a bad arrival airport.
const FIRST_FILE = csv(
  line(123, "LIS", "MAD", "08:00", "09:30"),
  line(124, "MAD", "LIS", "11:30", "13:00"),
  line(126, "LIS", "FAO", "16:00", "17:00"),
  line(127, "FAO", "LIS", "18:00", "19:00"),
  line(128, "LIS", "XX", "20:00", "21:00"),
);

const AFTER_FIRST = [
  "Q7-123-2026-11-02 LIS MAD 08:00 09:30",
  "Q7-124-2026-11-02 MAD LIS 11:30 13:00",
  "Q7-126-2026-11-02 LIS FAO 16:00 17:00",
  "Q7-127-2026-11-02 FAO LIS 18:00 19:00",
];

// The same four flights as CSV lines: a file that keeps the schedule as it is.
const AFTER_FIRST_LINES = [
  line(123, "LIS", "MAD", "08:00", "09:30"),
  line(124, "MAD", "LIS", "11:30", "13:00"),
  line(126, "LIS", "FAO", "16:00", "17:00"),
  line(127, "FAO", "LIS", "18:00", "19:00"),
];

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
  if (deploy.status !== 0) throw new Error(`prisma migrate deploy failed:\n${deploy.stdout}\n${deploy.stderr}`);

  db = await connect(testUrl);
  await sql("INSERT INTO airlines (code, name) VALUES ('Q7', 'Interline Air')");
  await sql(
    `INSERT INTO airports (iata, name, country) VALUES
     ('LIS', 'Lisbon', 'PT'), ('MAD', 'Madrid', 'ES'), ('OPO', 'Porto', 'PT'), ('FAO', 'Faro', 'PT')`,
  );
  await sql(
    `INSERT INTO flights (flight_key, airline_code, flight_number, dep_airport, arr_airport, dep_time_utc, arr_time_utc) VALUES
     ('Q7-123-2026-11-02', 'Q7', 123, 'LIS', 'MAD', '2026-11-02T08:00:00Z', '2026-11-02T09:30:00Z'),
     ('Q7-124-2026-11-02', 'Q7', 124, 'MAD', 'LIS', '2026-11-02T11:00:00Z', '2026-11-02T12:30:00Z'),
     ('Q7-125-2026-11-02', 'Q7', 125, 'LIS', 'OPO', '2026-11-02T14:00:00Z', '2026-11-02T15:00:00Z')`,
  );

  // ConfigModule reads the environment when app.module.ts is evaluated,
  // so the module is imported only after DATABASE_URL points at the test database.
  vi.stubEnv("DATABASE_URL", testUrl);
  // Port 1 is never open: the answers must not depend on what listens on the default engine address.
  vi.stubEnv("ENGINE_URL", "http://127.0.0.1:1");
  const { AppModule } = await import("./app.module.ts");
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = moduleRef.createNestApplication();
  await app.init();
}, 60_000);

afterAll(async () => {
  await app?.close();
  vi.unstubAllEnvs();
  await db?.end();
  if (admin !== undefined) {
    await admin.query(`DROP DATABASE IF EXISTS ${escapeIdentifier(dbName)} WITH (FORCE)`);
    await admin.end();
  }
});

describe("the airline code inside flight_key", () => {
  it("cannot be renamed while flights use it: ON UPDATE RESTRICT, not CASCADE", async () => {
    await expect(sql("UPDATE airlines SET code = 'Q8' WHERE code = 'Q7'")).rejects.toMatchObject({
      code: "23001",
      constraint: "flights_airline_code_fkey",
    });
    expect(await schedule()).toEqual(START);
  });

  it("an airline without flights can still be renamed", async () => {
    await sql("INSERT INTO airlines (code, name) VALUES ('Q9', 'Spare Air')");
    await expect(sql("UPDATE airlines SET code = 'Q1' WHERE code = 'Q9'")).resolves.toEqual([]);
    await sql("DELETE FROM airlines WHERE code = 'Q1'");
  });
});

let firstId = 0;

describe("POST /v1/schedule-imports", () => {
  it("puts the file into staging and answers with a preview; the live schedule is not touched", async () => {
    const res = await upload(FIRST_FILE);
    expect(res.status, res.text).toBe(201);
    const body = res.body as ImportBody;
    expect(typeof body.id).toBe("number");
    expect(body).toEqual({
      id: body.id,
      status: "ready",
      rows: 5,
      valid: 4,
      invalid: [{ line: 6, errors: ["arr_airport: expected a 3-letter IATA code"] }],
      diff: { added: 2, changed: 1, cancelled: 1 },
    });
    firstId = body.id;
    expect(await statusOf(firstId)).toBe("ready");
    const [staged] = await sql<{ count: number }>(
      "SELECT count(*)::int AS count FROM staged_flights WHERE import_id = $1",
      [firstId],
    );
    expect(staged?.count).toBe(4);
    expect(await schedule()).toEqual(START);
  });

  it("an empty file is a 422 problem, and the import is marked failed", async () => {
    const res = await upload("");
    expect(res.status).toBe(422);
    expect(res.headers["content-type"]).toMatch(/^application\/problem\+json/);
    expect(res.body).toMatchObject({ status: 422, detail: "the file is empty: no header line" });
    expect((await lastImport()).status).toBe("failed");
  });

  it("a file without valid rows is a 422: for the diff it would mean «cancel every flight»", async () => {
    const headerOnly = await upload(csv());
    expect(headerOnly.status).toBe(422);
    expect(headerOnly.body).toMatchObject({ detail: "the file has no valid rows (rows: 0)" });
    expect((await lastImport()).status).toBe("failed");

    const allBad = await upload(csv(line(130, "LIS", "XX", "08:00", "09:00"), line(131, "XX", "LIS", "10:00", "11:00")));
    expect(allBad.status).toBe(422);
    expect(allBad.body).toMatchObject({ detail: "the file has no valid rows (rows: 2)" });
    expect((await lastImport()).status).toBe("failed");
    expect(await schedule()).toEqual(START);
  });

  it("an airport the database does not know is a 422, not a 500", async () => {
    const res = await upload(csv(line(132, "LIS", "BCN", "08:00", "09:00")));
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ detail: "the file has an unknown airline or airport" });
    expect((await lastImport()).status).toBe("failed");
  });

  it("the same flight_key twice in one file is a 422", async () => {
    const twice = line(133, "LIS", "MAD", "08:00", "09:00");
    const res = await upload(csv(twice, twice));
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ detail: "the file has the same flight_key twice" });
    expect((await lastImport()).status).toBe("failed");
  });

  it("a header without required columns and an unclosed quote are 422 too", async () => {
    const columns = await upload("flight_key,airline_code\nQ7-1-2026-11-02,Q7\n");
    expect(columns.status).toBe(422);
    expect((columns.body as ProblemBody).detail).toMatch(/^CSV header is missing columns: /);

    const quote = await upload(csv(`"${line(134, "LIS", "MAD", "08:00", "09:00")}`, line(135, "LIS", "MAD", "10:00", "11:00")));
    expect(quote.status).toBe(422);
    expect((await lastImport()).status).toBe("failed");
  });

  it("the report keeps the first 100 bad rows; rows and valid count all of them", async () => {
    const bad = Array.from({ length: 150 }, (_, i) => line(200 + i, "LIS", "XX", "08:00", "09:00"));
    const res = await upload(csv(line(136, "LIS", "MAD", "08:00", "09:00"), ...bad));
    expect(res.status, res.text).toBe(201);
    expect(res.body).toMatchObject({ rows: 151, valid: 1 });
    expect((res.body as ImportBody).invalid).toHaveLength(100);
    expect(await schedule()).toEqual(START);
  });
});

describe("POST /v1/schedule-imports/:id/publish", () => {
  it("applies the import in one go and answers with what changed", async () => {
    const res = await publish(firstId);
    expect(res.status, res.text).toBe(200);
    expect(res.body).toEqual({ id: firstId, status: "published", added: 2, changed: 1, cancelled: 1 });
    expect(await statusOf(firstId)).toBe("published");
    expect(await schedule()).toEqual(AFTER_FIRST);

    expect((await request(server()).get("/v1/flights/Q7-126-2026-11-02")).status).toBe(200);
    expect((await request(server()).get("/v1/flights/Q7-125-2026-11-02")).status).toBe(404);
  });

  it("the same import again is a 409 problem, and nothing changes", async () => {
    const res = await publish(firstId);
    expect(res.status).toBe(409);
    expect(res.headers["content-type"]).toMatch(/^application\/problem\+json/);
    expect(res.body).toMatchObject({ status: 409, detail: `schedule import ${firstId} is published, expected ready` });
    expect(await schedule()).toEqual(AFTER_FIRST);
  });

  it("an import that failed is a 409; an unknown one is a 404; a non-number id is a 400", async () => {
    const failed = await upload("");
    expect(failed.status).toBe(422);
    const failedId = (await lastImport()).id;
    const res = await publish(failedId);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ detail: `schedule import ${failedId} is failed, expected ready` });

    const missing = await publish(999_999);
    expect(missing.status).toBe(404);
    expect(missing.body).toMatchObject({ detail: "schedule import 999999 not found" });

    expect((await publish("abc")).status).toBe(400);
    expect(await schedule()).toEqual(AFTER_FIRST);
  });

  it("two publishes of one import at the same time: exactly one applies it, the other is a 409", async () => {
    const res = await upload(csv(...AFTER_FIRST_LINES, line(129, "OPO", "LIS", "21:00", "22:00")));
    expect(res.status, res.text).toBe(201);
    const { id, diff } = res.body as ImportBody;
    expect(diff).toEqual({ added: 1, changed: 0, cancelled: 0 });

    const [a, b] = await Promise.all([publish(id), publish(id)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const applied = a.status === 200 ? a : b;
    expect(applied.body).toMatchObject({ added: 1, changed: 0, cancelled: 0 });
    expect(await schedule()).toEqual([...AFTER_FIRST, "Q7-129-2026-11-02 OPO LIS 21:00 22:00"]);
  });

  it("all or nothing: if the transaction cannot commit, the schedule and the import stay as they were", async () => {
    const before = await schedule();
    const res = await upload(csv(line(123, "LIS", "MAD", "08:00", "09:30"), line(140, "LIS", "OPO", "06:00", "07:00")));
    expect(res.status, res.text).toBe(201);
    const { id, diff } = res.body as ImportBody;
    expect(diff).toEqual({ added: 1, changed: 0, cancelled: 4 });

    // Deferred triggers let every statement of the publish run and then refuse the COMMIT, but only in the
    // transaction that also changed the import's status. A write that went around that transaction has
    // committed on its own and stays, and the checks below see it.
    await sql(`CREATE FUNCTION test_mark_publish() RETURNS trigger LANGUAGE plpgsql
               AS $$ BEGIN PERFORM set_config('test.publishing', 'on', true); RETURN NULL; END $$`);
    await sql(`CREATE TRIGGER test_mark_publish AFTER UPDATE OF status ON schedule_imports
               FOR EACH ROW EXECUTE FUNCTION test_mark_publish()`);
    await sql(`CREATE FUNCTION test_refuse_commit() RETURNS trigger LANGUAGE plpgsql
               AS $$ BEGIN
                 IF current_setting('test.publishing', true) = 'on' THEN RAISE EXCEPTION 'refused by the test'; END IF;
                 RETURN NULL;
               END $$`);
    await sql(`CREATE CONSTRAINT TRIGGER test_refuse_commit AFTER INSERT OR UPDATE OR DELETE ON flights
               DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION test_refuse_commit()`);
    try {
      const refused = await publish(id);
      expect(refused.status, refused.text).toBe(500);
      expect(await schedule()).toEqual(before);
      expect(await statusOf(id)).toBe("ready");
    } finally {
      await sql("DROP TRIGGER test_refuse_commit ON flights");
      await sql("DROP FUNCTION test_refuse_commit()");
      await sql("DROP TRIGGER test_mark_publish ON schedule_imports");
      await sql("DROP FUNCTION test_mark_publish()");
    }

    const again = await publish(id);
    expect(again.status, again.text).toBe(200);
    expect(again.body).toMatchObject({ added: 1, changed: 0, cancelled: 4 });
    expect(await schedule()).toEqual(["Q7-123-2026-11-02 LIS MAD 08:00 09:30", "Q7-140-2026-11-02 LIS OPO 06:00 07:00"]);
  });
});
