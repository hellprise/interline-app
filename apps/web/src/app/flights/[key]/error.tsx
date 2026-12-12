"use client";

export default function FlightError({
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  return (
    <main>
      <h1>Could not load the flight</h1>
      <p>The server is not answering. Try again in a moment.</p>
      <button type="button" onClick={() => retry()}>
        Try again
      </button>
    </main>
  );
}
