import { Injectable } from "@nestjs/common";
import type { ScheduleRow } from "@interline/schedule-import";
import type {
  Prisma,
  ScheduleImportStatus,
} from "../generated/prisma/client.ts";

export type Db = Prisma.TransactionClient;

export interface ScheduleDiff {
  added: number;
  changed: number;
  cancelled: number;
}

@Injectable()
export class ScheduleImportsRepository {
  async create(db: Db) {
    const created = await db.scheduleImport.create({
      data: {},
      select: { id: true },
    });
    return created.id;
  }

  async addBatch(db: Db, importId: number, rows: ScheduleRow[]) {
    await db.stagedFlight.createMany({
      data: rows.map((row) => ({
        importId,
        airlineCode: row.airline_code,
        key: row.flight_key,
        number: row.flight_number,
        arrAirport: row.arr_airport,
        depAirport: row.dep_airport,
        arrTimeUtc: new Date(row.arr_time_utc),
        depTimeUtc: new Date(row.dep_time_utc),
      })),
    });
  }

  async moveStatus(
    db: Db,
    importId: number,
    from: ScheduleImportStatus,
    to: ScheduleImportStatus,
  ) {
    const res = await db.scheduleImport.updateMany({
      where: { id: importId, status: from },
      data: { status: to },
    });

    return res.count > 0;
  }

  async diff(db: Db, importId: number) {
    // Cast count(*) to ::int because Postgres returns bigint, which JSON.stringify cannot serialize.
    const [row] = await db.$queryRaw<ScheduleDiff[]>`
      SELECT
        (SELECT count(*)::int FROM staged_flights s
          WHERE s.import_id = ${importId}
            AND NOT EXISTS (SELECT 1 FROM flights f WHERE f.flight_key = s.flight_key)) AS added,
        (SELECT count(*)::int FROM staged_flights s
          JOIN flights f ON f.flight_key = s.flight_key
          WHERE s.import_id = ${importId}
            AND (f.dep_airport, f.arr_airport, f.dep_time_utc, f.arr_time_utc)
                IS DISTINCT FROM (s.dep_airport, s.arr_airport, s.dep_time_utc, s.arr_time_utc)) AS changed,
        (SELECT count(*)::int FROM flights f
          WHERE NOT EXISTS (SELECT 1 FROM staged_flights s
                            WHERE s.import_id = ${importId} AND s.flight_key = f.flight_key)) AS cancelled`;

    return row;
  }

  async status(db: Db, importId: number): Promise<ScheduleImportStatus | null> {
    const scheduleImport = await db.scheduleImport.findUnique({
      where: { id: importId },
      select: { status: true },
    });

    return scheduleImport?.status ?? null;
  }
}
