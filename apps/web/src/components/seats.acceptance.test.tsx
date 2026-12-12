// Acceptance tests for the walking skeleton, part 1 — apps/web.
// Copy this file to apps/web/src/components/seats.acceptance.test.tsx and do not edit it.
// Renders <Seats> to an HTML string on the server, the way a Server Component page renders it,
// and reads the text without the tags: the markup is yours, the words and numbers are the contract.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Seats } from "./seats.tsx";

// The text a reader sees: tags out, spaces squeezed.
const textOf = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

describe("<Seats availability={…} />", () => {
  it("lists every cabin with its free seats, in the order engine sent them", () => {
    const html = renderToStaticMarkup(
      <Seats
        availability={{
          status: "ok",
          cabins: [
            { cabin: "business", available: 0 },
            { cabin: "economy", available: 42 },
          ],
        }}
      />,
    );
    // A sold-out cabin is shown with its 0, not dropped.
    expect(textOf(html)).toMatch(/business\D*\b0\b.*economy\D*\b42\b/);
  });

  it("engine unavailable: says the seats are unavailable and shows no number, not even 0", () => {
    const text = textOf(renderToStaticMarkup(<Seats availability={{ status: "unavailable" }} />));
    expect(text).toMatch(/unavailable/i);
    expect(text).not.toMatch(/\d/);
  });

  it("no cabins on sale: says so instead of an empty table", () => {
    const text = textOf(renderToStaticMarkup(<Seats availability={{ status: "ok", cabins: [] }} />));
    expect(text).toMatch(/no seats/i);
  });
});
