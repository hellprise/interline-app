import type { Readable } from "node:stream";
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  importSchedule,
  ScheduleFileError,
  type RowError,
} from "@interline/schedule-import";
import { Prisma } from "../generated/prisma/client.ts";
import { PrismaService } from "../prisma/prisma.service.ts";
import {
  ScheduleImportsRepository,
  type ScheduleDiff,
} from "./schedule-imports.repository.ts";
import { ScheduleRepository } from "./schedule.repository.ts";

export interface ImportView {
  id: number;
  status: "ready";
  rows: number;
  valid: number;
  invalid: RowError[];
  diff: ScheduleDiff;
}

export interface PublishView extends ScheduleDiff {
  id: number;
  status: "published";
}

@Injectable()
export class ScheduleImportsService {
  private readonly prisma: PrismaService;
  private readonly repository: ScheduleImportsRepository;
  private readonly schedule: ScheduleRepository;
  private readonly logger: Logger = new Logger(ScheduleImportsService.name);

  constructor(
    prisma: PrismaService,
    repository: ScheduleImportsRepository,
    schedule: ScheduleRepository,
  ) {
    this.prisma = prisma;
    this.repository = repository;
    this.schedule = schedule;
  }

  async importCsv(input: Readable): Promise<ImportView> {
    const id = await this.repository.create(this.prisma);

    try {
      const result = await importSchedule(input, {
        onBatch: (rows) => this.repository.addBatch(this.prisma, id, rows),
      });

      if (result.valid === 0) {
        throw new UnprocessableEntityException(
          `the file has no valid rows (rows: ${result.rows})`,
        );
      }

      const diff = await this.repository.diff(this.prisma, id);

      await this.repository.moveStatus(this.prisma, id, "receiving", "ready");

      return {
        id,
        diff,
        invalid: result.invalid,
        rows: result.rows,
        valid: result.valid,
        status: "ready",
      };
    } catch (error) {
      try {
        await this.repository.moveStatus(
          this.prisma,
          id,
          "receiving",
          "failed",
        );
      } catch (cleanupError) {
        this.logger.error(
          `failed to move schedule import ${id} to failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`,
        );
      }

      if (error instanceof ScheduleFileError) {
        throw new UnprocessableEntityException(error.message);
      }

      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        const code = (error as { code: string }).code;

        if (code === "P2002") {
          throw new UnprocessableEntityException(
            "the file has the same flight_key twice",
          );
        }

        if (code === "P2003") {
          throw new UnprocessableEntityException(
            "the file has an unknown airline or airport",
          );
        }
      }

      throw error;
    }
  }

  async publish(id: number): Promise<PublishView> {
    const PUBLISH_LOCK_KEY = 1001;

    const result: Promise<PublishView> = this.prisma.$transaction(
      async (tx) => {
        // Serialize concurrent publishes across different imports so they never interleave diffs.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${PUBLISH_LOCK_KEY})`;

        // Check status first, because applyImport will succeed even if the import is not ready.
        if (!(await this.repository.moveStatus(tx, id, "ready", "published"))) {
          const status = await this.repository.status(tx, id);

          if (status === null) {
            throw new NotFoundException(`schedule import ${id} not found`);
          } else {
            throw new ConflictException(
              `schedule import ${id} is ${status}, expected ready`,
            );
          }
        }

        const applied = await this.schedule.applyImport(tx, id);

        return { id, status: "published", ...applied };
      },
    );

    return result;
  }
}
