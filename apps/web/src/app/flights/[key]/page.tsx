import { notFound } from "next/navigation";
import { FlightCard } from "../../../components/flight-card.tsx";
import { getFlight } from "../../../lib/flights.ts";

export default async function FlightPage({
  params,
}: {
  params: Promise<{ key: string }>;
}) {
  const key = (await params).key;
  const result = await getFlight(key);

  if (result.kind === "not-found") notFound();

  if (result.kind === "invalid-key") {
    return (
      <main>
        <h1>Invalid flight number</h1>
        <p>{`"${key}" does not look like "Q7-123-2026-11-02" (${result.reason}).`}</p>
      </main>
    );
  }

  return <FlightCard flight={result.flight} />;
}
