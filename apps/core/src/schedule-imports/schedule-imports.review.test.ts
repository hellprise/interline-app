import "reflect-metadata";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Client, escapeIdentifier, type QueryResultRow } from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const coreDir = join(import.meta.dirname, "..", "..");
const prismaCli = join(coreDir, "node_modules", ".bin", "prisma");
const dbName = `core_import_review_${process.pid}_${Date.now()}`;

let testUrl = "";
let admin: Client | undefined;
let db: Client | undefined;
let app: INestApplication | undefined;

const HEADER =
  "flight_key,airline_code,flight_number,dep_airport,arr_airport,dep_time_utc,arr_time_utc";

function flightLine(
  number: number,
  from: string,
  to: string,
  dep: string,
  arr: string,
): string {
  return `Q7-${number}-2026-11-02,Q7,${number},${from},${to},2026-11-02T${dep}:00Z,2026-11-02T${arr}:00Z`;
}

function csv(...lines: string[]): string {
  return [HEADER, ...lines].join("\n") + "\n";
}

function withDatabase(url: string, name: string): string {
  const next = new URL(url);
  next.pathname = `/${name}`;
  return next.toString();
}

async function sql<Row extends QueryResultRow>(
  text: string,
  values: unknown[] = [],
): Promise<Row[]> {
  if (db === undefined) throw new Error("test database is not ready");
  return (await db.query<Row>(text, values)).rows;
}

function server() {
  if (app === undefined) throw new Error("test app is not ready");
  return app.getHttpServer() as Parameters<typeof request>[0];
}

async function waitForLockCount(expected: number): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    const [row] = await sql<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    if ((row?.n ?? 0) >= expected) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${expected} Lock waiter(s)`);
}

beforeAll(async () => {
  const baseUrl = process.env["DATABASE_URL"];
  if (!baseUrl) {
    throw new Error("DATABASE_URL is not set");
  }
  testUrl = withDatabase(baseUrl, dbName);
  admin = new Client({ connectionString: withDatabase(baseUrl, "postgres") });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${escapeIdentifier(dbName)}`);

  const deploy = spawnSync(prismaCli, ["migrate", "deploy"], {
    cwd: coreDir,
    env: { ...process.env, DATABASE_URL: testUrl },
    encoding: "utf8",
  });
  if (deploy.status !== 0) {
    throw new Error(`prisma migrate deploy failed:\n${deploy.stderr}`);
  }

  db = new Client({ connectionString: testUrl });
  await db.connect();

  await sql("INSERT INTO airlines (code, name) VALUES ('Q7', 'Interline Air')");
  await sql(
    `INSERT INTO airports (iata, name, country) VALUES
     ('LIS', 'Lisbon', 'PT'), ('MAD', 'Madrid', 'ES'), ('OPO', 'Porto', 'PT')`,
  );

  vi.stubEnv("DATABASE_URL", testUrl);
  const { AppModule } = await import("../app.module.ts");
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();
  app = moduleRef.createNestApplication();
  await app.init();
}, 60_000);

afterAll(async () => {
  await app?.close();
  vi.unstubAllEnvs();
  await db?.end();
  if (admin !== undefined) {
    await admin.query(
      `DROP DATABASE IF EXISTS ${escapeIdentifier(dbName)} WITH (FORCE)`,
    );
    await admin.end();
  }
});

describe("POST /v1/schedule-imports content-type validation", () => {
  it("returns 415 for non-CSV body without creating an import row", async () => {
    const res = await request(server())
      .post("/v1/schedule-imports")
      .type("application/x-www-form-urlencoded")
      .send(csv(flightLine(101, "LIS", "MAD", "08:00", "09:30")));

    expect(res.status, res.text).toBe(415);

    const [row] = await sql<{ n: number }>(
      "SELECT count(*)::int AS n FROM schedule_imports",
    );
    expect(row?.n).toBe(0);
  });

  it("accepts text/csv; charset=utf-8 and returns 201", async () => {
    const res = await request(server())
      .post("/v1/schedule-imports")
      .set("Content-Type", "text/csv; charset=utf-8")
      .send(csv(flightLine(101, "LIS", "MAD", "08:00", "09:30")));

    expect(res.status, res.text).toBe(201);
  });
});

describe("POST /v1/schedule-imports/:id/publish concurrency across imports", () => {
  it("serializes different imports with pg_advisory_xact_lock so schedules never mix", async () => {
    // Seed live flights P (101) and Q (102).
    await sql(
      `INSERT INTO flights (flight_key, airline_code, flight_number, dep_airport, arr_airport, dep_time_utc, arr_time_utc) VALUES
       ('Q7-101-2026-11-02', 'Q7', 101, 'LIS', 'MAD', '2026-11-02T08:00:00Z', '2026-11-02T09:30:00Z'),
       ('Q7-102-2026-11-02', 'Q7', 102, 'MAD', 'LIS', '2026-11-02T11:00:00Z', '2026-11-02T12:30:00Z')`,
    );

    // Import A = {P}, Import B = {Q, R}.
    const resA = await request(server())
      .post("/v1/schedule-imports")
      .set("Content-Type", "text/csv")
      .send(csv(flightLine(101, "LIS", "MAD", "08:00", "09:30")));
    expect(resA.status, resA.text).toBe(201);
    const idA = (resA.body as { id: number }).id;

    const resB = await request(server())
      .post("/v1/schedule-imports")
      .set("Content-Type", "text/csv")
      .send(
        csv(
          flightLine(102, "MAD", "LIS", "11:00", "12:30"),
          flightLine(103, "LIS", "OPO", "14:00", "15:00"),
        ),
      );
    expect(resB.status, resB.text).toBe(201);
    const idB = (resB.body as { id: number }).id;

    // Hold row Q in a separate transaction so publish(A) stops on DELETE of Q.
    const blocker = new Client({ connectionString: testUrl });
    await blocker.connect();
    await blocker.query("BEGIN");
    await blocker.query(
      "SELECT 1 FROM flights WHERE flight_key = 'Q7-102-2026-11-02' FOR UPDATE",
    );

    try {
      // supertest Request is lazy (thennable): attach .then() so it dispatches immediately.
      const pubA = request(server())
        .post(`/v1/schedule-imports/${idA}/publish`)
        .then((res) => res);
      await waitForLockCount(1);

      const pubB = request(server())
        .post(`/v1/schedule-imports/${idB}/publish`)
        .then((res) => res);
      await new Promise((resolve) => setTimeout(resolve, 100));

      await blocker.query("COMMIT");

      const [rA, rB] = await Promise.all([pubA, pubB]);
      expect(rA.status, rA.text).toBe(200);
      expect(rB.status, rB.text).toBe(200);
    } finally {
      await blocker.end();
    }

    const keys = await sql<{ flight_key: string }>(
      "SELECT flight_key FROM flights ORDER BY flight_key",
    );
    expect(keys.map((r) => r.flight_key)).toEqual([
      "Q7-102-2026-11-02",
      "Q7-103-2026-11-02",
    ]);
  });
});
