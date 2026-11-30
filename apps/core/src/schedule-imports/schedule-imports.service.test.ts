import { Readable } from "node:stream";
import { Logger, UnprocessableEntityException } from "@nestjs/common";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PrismaService } from "../prisma/prisma.service.ts";
import type { ScheduleImportsRepository } from "./schedule-imports.repository.ts";
import { ScheduleImportsService } from "./schedule-imports.service.ts";
import type { ScheduleRepository } from "./schedule.repository.ts";

describe("ScheduleImportsService error cleanup", () => {
  afterEach(() => vi.restoreAllMocks());

  it("keeps 422 from a broken CSV when marking the import failed throws", async () => {
    const errorSpy = vi
      .spyOn(Logger.prototype, "error")
      .mockImplementation(() => undefined);

    const fakeRepo: Pick<
      ScheduleImportsRepository,
      "create" | "addBatch" | "moveStatus" | "diff" | "status"
    > = {
      create: vi.fn(() => Promise.resolve(42)),
      addBatch: vi.fn(() => Promise.resolve()),
      moveStatus: vi.fn((_db, _id, _from, to) =>
        to === "failed"
          ? Promise.reject(new Error("db connection lost"))
          : Promise.resolve(true),
      ),
      diff: vi.fn(() =>
        Promise.resolve({ added: 0, changed: 0, cancelled: 0 }),
      ),
      status: vi.fn(() => Promise.resolve("receiving" as const)),
    };

    const service = new ScheduleImportsService(
      {} as PrismaService,
      fakeRepo,
      {} as ScheduleRepository,
    );

    await expect(service.importCsv(Readable.from([""]))).rejects.toThrow(
      UnprocessableEntityException,
    );

    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining("42"));
  });
});
