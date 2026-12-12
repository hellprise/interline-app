export interface CabinSeats {
  cabin: string;
  available: number;
}

export type Availability =
  | { status: "ok"; cabins: CabinSeats[] }
  | { status: "unavailable" };

interface AirlineJson {
  code: string;
  name: string;
}

interface AirportJson {
  iata: string;
  name: string;
  country: string;
}

export interface FlightJson {
  key: string;
  number: number;
  departure: string; // ISO 8601 in UTC: there is no Date in JSON -> converted to a string
  arrival: string;
  airline: AirlineJson;
  from: AirportJson;
  to: AirportJson;
  availability: Availability;
}
