import type { Availability } from "@interline/contracts";

export function Seats({ availability }: { availability: Availability }) {
  if (availability.status === "unavailable") {
    return <p role="status">Seats are unavailable right now.</p>;
  }

  if (availability.status === "ok" && availability.cabins.length === 0) {
    return <p>No seats are on sale for this flight.</p>;
  }

  return (
    <table>
      <thead>
        <tr>
          <th scope="col">Cabin</th>
          <th scope="col">Seats left</th>
        </tr>
      </thead>
      <tbody>
        {availability.cabins.map((c) => (
          <tr key={c.cabin}>
            <td>{c.cabin}</td>
            <td>{c.available}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
