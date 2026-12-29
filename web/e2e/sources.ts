import type { Page } from "@playwright/test";

/** Made-up sources, sent as the screen sends them. */

const person = (given: string, family: string) => ({ given, family });
const on = (...parts: number[]) => ({ "date-parts": [parts] });

interface Made {
  kind: string;
  fields: object;
  note?: string;
  always_listed?: boolean;
}

const kept = {
  archive_location: "Box 4, Folder 12",
  archive_collection: "Avery Family Papers",
  archive: "Example County Library",
  "archive-place": "Springfield",
};
export const mixedSources: Made[] = [
  {
    kind: "book",
    fields: {
      author: [person("Thomas", "Avery")],
      title: "A Hall of Our Own",
      publisher: "Harbor Press",
      issued: on(1988),
    },
  },
  {
    kind: "book",
    fields: {
      author: [person("Ann", "Doe"), person("Bo", "Roe"), person("Cy", "Poe")],
      title:
        "Rivers, Roads, and Rented Rooms: How Small Congregations Found a Place to Meet in the Years after the War, with Letters and Photographs from Eleven Towns",
      publisher: "Example Press",
      issued: { "date-parts": [[1998], [2001]] },
    },
  },
  { kind: "magazine", fields: { "container-title": "The Lantern", issued: on(1977, 9) } },
  {
    kind: "newspaper",
    fields: {
      author: [person("Zoë", "Šimek")],
      title: "The café that was a chapel",
      "container-title": "Springfield Courier",
      issued: on(1951, 5, 2),
    },
    note: "Ask at the library about the photograph.",
  },
  {
    kind: "letter",
    fields: {
      author: [person("Ruth", "Ellison")],
      recipient: [person("Thomas", "Avery")],
      issued: on(1952, 11, 3),
      ...kept,
    },
  },
  {
    kind: "sermon",
    fields: {
      author: [person("Ivor", "Lunde")],
      title: "On Hope",
      issued: on(1961, 4, 2),
    },
  },
  {
    kind: "interview",
    fields: {
      author: [person("Ruth", "Ellison")],
      interviewer: [person("Test", "Admin")],
      issued: on(2020, 5, 6),
    },
  },
  {
    kind: "church_record",
    fields: {
      author: [{ literal: "Hill Street Church" }],
      title: "Minutes of the board",
      issued: { literal: "sometime in the war" },
      ...kept,
    },
  },
  { kind: "website", fields: { URL: "https://www.example.org/about/our-history" } },
];

export async function addSources(page: Page, sources: Made[] = mixedSources): Promise<number[]> {
  const ids: number[] = [];
  for (const [index, { kind, fields, note = "", always_listed = false }] of sources.entries()) {
    const key = `source${String(index).padStart(6, "0")}`;
    const response = await page.request.post("/api/sources", {
      data: { key, kind, fields, note, always_listed },
      headers: { Origin: new URL(page.url()).origin },
    });
    if (!response.ok()) throw new Error(await response.text());
    ids.push(((await response.json()) as { id: number }).id);
  }
  return ids;
}
