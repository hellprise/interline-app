// Acceptance tests for the Prisma lesson 2 project stage — limits of the streaming import.
// Copy this file to packages/schedule-import/src/import-limits.acceptance.test.ts and do not edit it.
// No database: the import is fed from an in-memory stream.
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { importSchedule, ScheduleFileError } from "./index.ts";

const HEADER = "flight_key,airline_code,flight_number,dep_airport,arr_airport,dep_time_utc,arr_time_utc";
const GOOD = "Q7-123-2026-11-02,Q7,123,LIS,MAD,2026-11-02T08:00:00Z,2026-11-02T09:30:00Z";

// A row with a bad arrival airport: one error per row, the rest of the row is valid.
function bad(i: number): string {
  return `Q7-${i}-2026-11-02,Q7,${i},LIS,XX,2026-11-02T08:00:00Z,2026-11-02T09:30:00Z`;
}

function file(text: string): Readable {
  return Readable.from(text === "" ? [] : [text]);
}

async function failure(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("the import resolved, an error was expected");
}

describe("batchSize and maxErrors are checked before the file is read", () => {
  it.each([0, -1, 1.5, Number.NaN])("batchSize %s is a RangeError, and no row is read", async (batchSize) => {
    const onBatch = vi.fn(async () => {});
    const input = file(`${HEADER}\n${GOOD}\n`);
    const error = await failure(importSchedule(input, { onBatch, batchSize }));
    expect(error).toBeInstanceOf(RangeError);
    expect(error.message).toBe(`batchSize must be a whole number from 1, got ${batchSize}`);
    expect(input.readableDidRead).toBe(false);
    expect(onBatch).not.toHaveBeenCalled();
  });

  it.each([-1, 2.5])("maxErrors %s is a RangeError", async (maxErrors) => {
    const error = await failure(importSchedule(file(`${HEADER}\n`), { onBatch: async () => {}, maxErrors }));
    expect(error).toBeInstanceOf(RangeError);
    expect(error.message).toBe(`maxErrors must be a whole number from 0, got ${maxErrors}`);
  });
});

describe("a broken file is a ScheduleFileError, not «0 rows»", () => {
  it.each([
    ["no bytes at all", ""],
    ["only a BOM", "﻿"],
    ["only empty lines", "\n\n\n"],
    ["only empty Windows lines", "\r\n\r\n"],
  ])("%s: the file is empty", async (_, text) => {
    const onBatch = vi.fn(async () => {});
    const error = await failure(importSchedule(file(text), { onBatch }));
    expect(error).toBeInstanceOf(ScheduleFileError);
    expect(error.message).toBe("the file is empty: no header line");
    expect(onBatch).not.toHaveBeenCalled();
  });

  it("a header without rows is still a valid, empty import: rejecting it is the caller's decision", async () => {
    await expect(importSchedule(file(`${HEADER}\n`), { onBatch: async () => {} })).resolves.toEqual({
      rows: 0,
      valid: 0,
      invalid: [],
    });
  });

  it("a header without required columns is a ScheduleFileError", async () => {
    const error = await failure(importSchedule(file("flight_key,airline_code\nQ7-1-2026-11-02,Q7\n"), { onBatch: async () => {} }));
    expect(error).toBeInstanceOf(ScheduleFileError);
    expect(error.message).toMatch(/^CSV header is missing columns: flight_number, /);
  });

  it("an unclosed quote is a ScheduleFileError that keeps the parser error as its cause", async () => {
    const text = `${HEADER}\n"${GOOD}\n${GOOD}\n`;
    const error = await failure(importSchedule(file(text), { onBatch: async () => {} }));
    expect(error).toBeInstanceOf(ScheduleFileError);
    expect((error.cause as { code?: unknown } | undefined)?.code).toMatch(/^CSV_/);
  });
});

describe("the report of bad rows is capped, the count of them is not", () => {
  const lines = [HEADER, GOOD, ...Array.from({ length: 250 }, (_, i) => bad(i + 1))];
  const text = lines.join("\n") + "\n";

  it("keeps the first 100 bad rows by default; rows - valid still counts all 250", async () => {
    const result = await importSchedule(file(text), { onBatch: async () => {} });
    expect(result.rows).toBe(251);
    expect(result.valid).toBe(1);
    expect(result.invalid).toHaveLength(100);
    expect(result.invalid[0]).toEqual({ line: 3, errors: ["arr_airport: expected a 3-letter IATA code"] });
    expect(result.invalid.at(-1)?.line).toBe(102);
  });

  it("maxErrors sets the cap, and 0 keeps no rows in the report", async () => {
    const three = await importSchedule(file(text), { onBatch: async () => {}, maxErrors: 3 });
    expect(three.invalid.map((e) => e.line)).toEqual([3, 4, 5]);
    const none = await importSchedule(file(text), { onBatch: async () => {}, maxErrors: 0 });
    expect(none).toEqual({ rows: 251, valid: 1, invalid: [] });
  });
});
