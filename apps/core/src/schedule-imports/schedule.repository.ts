import { Injectable } from "@nestjs/common";
import type { Db, ScheduleDiff } from "./schedule-imports.repository.ts";

@Injectable()
export class ScheduleRepository {
  async applyImport(db: Db, importId: number): Promise<ScheduleDiff> {
    const added = await db.$executeRaw`
        INSERT INTO flights (flight_key, airline_code, flight_number, dep_airport, arr_airport, dep_time_utc, arr_time_utc)
        SELECT s.flight_key, s.airline_code, s.flight_number, s.dep_airport, s.arr_airport, s.dep_time_utc, s.arr_time_utc
        FROM staged_flights s
        WHERE s.import_id = ${importId}
            AND NOT EXISTS (SELECT 1 FROM flights f WHERE f.flight_key = s.flight_key)
      `;

    const changed = await db.$executeRaw`
        UPDATE flights f
        SET dep_airport = s.dep_airport, arr_airport = s.arr_airport, dep_time_utc = s.dep_time_utc, arr_time_utc = s.arr_time_utc
        FROM staged_flights s
        WHERE s.import_id = ${importId} AND s.flight_key = f.flight_key
            AND (f.dep_airport, f.arr_airport, f.dep_time_utc, f.arr_time_utc)
                IS DISTINCT FROM (s.dep_airport, s.arr_airport, s.dep_time_utc, s.arr_time_utc)
      `;

    const cancelled = await db.$executeRaw`
        DELETE FROM flights f 
        WHERE NOT EXISTS (SELECT 1 FROM staged_flights s
                          WHERE s.import_id = ${importId} AND s.flight_key = f.flight_key)
      `;

    return { added, cancelled, changed };
  }
}
