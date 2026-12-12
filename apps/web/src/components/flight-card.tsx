import type { FlightJson } from "@interline/contracts";
import { Seats } from "./seats.tsx";

function utc(iso: string): string {
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

export function FlightCard({ flight }: { flight: FlightJson }) {
  return (
    <main>
      <h1>{`${flight.airline.code} ${flight.number}`}</h1>
      <p>{flight.airline.name}</p>
      <p>{`${flight.from.name} (${flight.from.iata}) → ${flight.to.name} (${flight.to.iata})`}</p>
      <p>{`Departs ${utc(flight.departure)}, arrives ${utc(flight.arrival)}`}</p>

      <h2>Seats</h2>
      <Seats availability={flight.availability} />
    </main>
  );
}
