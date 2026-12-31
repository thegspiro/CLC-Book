import type { Page } from "@playwright/test";

/** Made-up people, places, and things, sent as the screen sends them. */

interface Made {
  kind: string;
  name: string;
  thing?: string;
  others?: { name: string; points: boolean; published?: string }[];
  note?: string;
  published?: string;
}

export const somePeople: Made[] = [
  {
    kind: "person",
    name: "Avery, Thomas",
    others: [
      { name: "Tom", points: false },
      { name: "Brother Avery of the Hill Street Hall", points: true },
    ],
    note: "Born near the river, or so his sister wrote.\n\nAsk the library for his letters.",
  },
  { kind: "person", name: "Avery, T. B.", note: "On the list of 1951." },
  { kind: "person", name: "Šimek, Zoë" },
  { kind: "place", name: "Springfield, Example County" },
  {
    kind: "thing",
    thing: "organization",
    name: "Hill Street Hall and Reading Room for Travelers and Their Families, Later the Hall of the Four Rivers",
    others: [{ name: "The Hall", points: true }],
  },
  { kind: "thing", thing: "event", name: "Spring Meeting of 1977" },
  { kind: "thing", thing: "publication", name: "The Lantern" },
];

export async function addPeople(page: Page, people: Made[] = somePeople): Promise<number[]> {
  const ids: number[] = [];
  for (const [index, one] of people.entries()) {
    const { kind, name, thing = null, others = [], note = "", published } = one;
    const key = `person${String(index).padStart(6, "0")}`;
    const response = await page.request.post("/api/subjects", {
      data: { key, kind, thing, name, others, note, ...(published && { published }) },
      headers: { Origin: new URL(page.url()).origin },
    });
    if (!response.ok()) throw new Error(await response.text());
    ids.push(((await response.json()) as { id: number }).id);
  }
  return ids;
}
