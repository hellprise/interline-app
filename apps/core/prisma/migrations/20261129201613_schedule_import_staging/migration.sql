-- CreateEnum
CREATE TYPE "schedule_import_status" AS ENUM ('receiving', 'ready', 'failed', 'published');

-- DropForeignKey
ALTER TABLE "flights" DROP CONSTRAINT "flights_airline_code_fkey";

-- CreateTable
CREATE TABLE "schedule_imports" (
    "id" SERIAL NOT NULL,
    "status" "schedule_import_status" NOT NULL DEFAULT 'receiving',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "schedule_imports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staged_flights" (
    "import_id" INTEGER NOT NULL,
    "flight_key" TEXT NOT NULL,
    "airline_code" TEXT NOT NULL,
    "flight_number" INTEGER NOT NULL,
    "dep_airport" TEXT NOT NULL,
    "arr_airport" TEXT NOT NULL,
    "dep_time_utc" TIMESTAMPTZ NOT NULL,
    "arr_time_utc" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "staged_flights_pkey" PRIMARY KEY ("import_id","flight_key")
);

-- AddForeignKey
ALTER TABLE "flights" ADD CONSTRAINT "flights_airline_code_fkey" FOREIGN KEY ("airline_code") REFERENCES "airlines"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "staged_flights" ADD CONSTRAINT "staged_flights_import_id_fkey" FOREIGN KEY ("import_id") REFERENCES "schedule_imports"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staged_flights" ADD CONSTRAINT "staged_flights_airline_code_fkey" FOREIGN KEY ("airline_code") REFERENCES "airlines"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "staged_flights" ADD CONSTRAINT "staged_flights_dep_airport_fkey" FOREIGN KEY ("dep_airport") REFERENCES "airports"("iata") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staged_flights" ADD CONSTRAINT "staged_flights_arr_airport_fkey" FOREIGN KEY ("arr_airport") REFERENCES "airports"("iata") ON DELETE RESTRICT ON UPDATE CASCADE;
