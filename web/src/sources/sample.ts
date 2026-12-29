/** Made-up sources for the tests, and a stand-in for the part of the server that keeps them. */

import type { Content, Edition, Fields, Kind, PieceNotes, Source, Version } from "./types";

let ids = 0;

export const source = (kind: Kind, fields: Fields, more: Partial<Source> = {}): Source => ({
  id: ++ids,
  ...{ kind, fields, note: "", always_listed: false, revision: 1, removed: false },
  updated_at: "2026-12-29T10:00:00Z",
  ...more,
});

const ann = { family: "Doe", given: "Ann" };
const on = (...parts: number[]) => ({ "date-parts": [parts] });

export const rivers = source("book", {
  author: [ann, { family: "Roe", given: "Bo" }],
  title: "A History of Rivers",
  publisher: "Example Press",
  issued: on(1987),
});
export const news = source("magazine", { "container-title": "River News", issued: on(1977, 9) });
export const cafe = source(
  "newspaper",
  {
    author: [{ family: "Šimek", given: "Zoë" }],
    title: "The café that was a chapel",
    "container-title": "Springfield Courier",
    issued: on(1951, 5, 2),
  },
  { note: "Ask at the library about the photograph." },
);
export const talk = source("interview", {
  author: [{ family: "Moe", given: "Eve" }],
  interviewer: [ann],
  issued: on(2020, 5, 6),
});
export const gone = source(
  "letter",
  { author: [ann], recipient: [{ family: "Poe" }], archive: "Example Library" },
  { removed: true },
);
export const some = [rivers, news, cafe, talk, gone];

/** What the texts of the sample book cite, and where they still need a source. */
export const bookNotes: { pieces: PieceNotes[] } = {
  pieces: [
    {
      ...{ id: 11, revision: 1 },
      cited: [
        { source_id: cafe.id, count: 1, heading_id: null },
        { source_id: cafe.id, count: 2, heading_id: "findingahome" },
        { source_id: rivers.id, count: 1, heading_id: "findingahome" },
      ],
      needed: [
        {
          ...{ id: "winter000000", note: "Ask Ruth", heading_id: "findingahome" },
          excerpt: "Nobody expected it to last the winter.",
        },
        { id: "blank0000000", note: "", excerpt: "", heading_id: null },
      ],
    },
    { id: 12, revision: 1, cited: [], needed: [] },
    {
      ...{ id: 40, revision: 1 },
      cited: [{ source_id: cafe.id, count: 1, heading_id: null }],
      needed: [{ id: "aside0000000", note: "", excerpt: "He was paid.", heading_id: null }],
    },
  ],
};

const refusal = (status: number, error: string) => ({ status, error });

/** Answers as the server does, for fakeServer. */
export function sourcesModel(start: Source[] = some) {
  const now = {
    sources: [...start],
    edition: "18" as Edition,
    keys: new Map<string, number>(),
    versions: new Map<number, Version[]>(),
  };
  const replace = (next: Source) => {
    now.sources = now.sources.map((one) => (one.id === next.id ? next : one));
    return next;
  };
  const find = (id: number) => now.sources.find((one) => one.id === id);
  const save = (id: number, content: Content) => {
    const before = find(id);
    if (before === undefined) throw new Error("no such source");
    const version = { created_at: before.updated_at, by: "Test Admin", ...before };
    now.versions.set(id, [version, ...(now.versions.get(id) ?? [])]);
    return replace({ ...before, ...content, revision: before.revision + 1 });
  };
  const routes: Record<string, object | ((body: unknown) => object)> = {
    "GET /notes": { pieces: [] },
    "GET /sources": () => ({ edition: now.edition, sources: now.sources }),
    "PUT /sources/edition": (body) => {
      now.edition = (body as { edition: Edition }).edition;
      return { edition: now.edition };
    },
    "POST /sources": (body) => {
      const { key, ...content } = body as Content & { key: string };
      const before = find(now.keys.get(key) ?? 0);
      if (before !== undefined) return before;
      const made = source(content.kind, content.fields, content);
      now.sources.push(made);
      now.keys.set(key, made.id);
      route(made.id);
      return made;
    },
  };
  const route = (id: number) => {
    routes[`PUT /sources/${id}`] = (body) => {
      const { revision, ...content } = body as Content & { revision: number };
      const before = find(id);
      if (before === undefined) return refusal(404, "not_found");
      if (before.removed) return refusal(409, "source_removed");
      if (before.revision !== revision) return refusal(409, "source_changed");
      return save(id, content);
    };
    routes[`GET /sources/${id}/versions`] = () => now.versions.get(id) ?? [];
    for (const [path, removed] of [
      ["remove", true],
      ["put-back", false],
    ] as const)
      routes[`POST /sources/${id}/${path}`] = () => {
        const before = find(id);
        return before === undefined ? refusal(404, "not_found") : replace({ ...before, removed });
      };
  };
  for (const { id } of start) route(id);
  return { now, routes, save };
}
