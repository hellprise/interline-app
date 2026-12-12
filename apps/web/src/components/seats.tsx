import type { Availability } from "@interline/contracts";

export function Seats({ availability }: { availability: Availability }) {
  if (availability.status === "unavailable") {
    return <p role="status">Seats are unavailable right now.</p>;
  }

  if (availability.status === "ok" && availability.cabins.length === 0) {
    return <p>No seats are on sale for this flight.</p>;
  }

  return (
    <section>
      <header>
        <div>Cabin</div>
        <div>Seats left</div>
      </header>

      <div>
        {availability.cabins.map((c) => (
          <div key={c.cabin}>
            <div>{c.cabin}</div>
            <div>{c.available}</div>
          </div>
        ))}
      </div>
    </section>
  );
}
