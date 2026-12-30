/** Made-up records for the tests, and a stand-in for the part of the server that keeps them. */

import type { Content, FamilyLink, StoredLink, Subject, Version } from "./types";
import { isSame } from "./words";

let ids = 0;

export const subject = (name: string, more: Partial<Subject> = {}): Subject => ({
  id: ++ids,
  ...{ kind: "person", thing: null, name, published: "", others: [], note: "", facts: {} },
  ...{ revision: 1, removed: false, merged_into: null },
  updated_at: "2026-12-30T10:00:00Z",
  ...more,
});

export const thomas = subject("Avery, Thomas", {
  others: [
    { name: "Tom", points: false },
    { name: "Brother Avery", points: true },
  ],
  note: "Ask the library for his letters.",
});
export const known = subject("Lee, Ann", {
  facts: {
    story: "She kept the books of the mill by the river.",
    rows: [
      {
        ...{ id: "bornbornborn", kind: "born", words: "Springfield", source_id: null, pages: "" },
        ...{ from: { "date-parts": [[1901, 5]], circa: true }, to: null },
      },
      {
        ...{ id: "rolerolerole", kind: "role", words: "Clerk at the Millrace", source_id: null },
        ...{ from: { "date-parts": [[1920]] }, to: { "date-parts": [[1931]] }, pages: "" },
      },
    ],
  },
});
export const zoe = subject("Šimek, Zoë");
export const hill = subject("Hill Street Hall", { kind: "place" });
export const lantern = subject("The Lantern", { kind: "thing", thing: "publication" });
export const gone = subject("Poe, Cy", { removed: true });
export const tommy = subject("Avery, Tommy", { merged_into: thomas.id });
export const some = [thomas, zoe, hill, lantern, gone, tommy];

export const link = (
  from: Subject,
  to: Subject,
  kind: FamilyLink["kind"],
  words = "",
): FamilyLink => ({ id: ++ids, from_id: from.id, to_id: to.id, kind, words });

const refusal = (status: number, error: string) => ({ status, error });

/** Answers as the server does, for fakeServer. */
export function subjectsModel(start: Subject[] = some, links: FamilyLink[] = []) {
  const now = { subjects: start, links };
  const made = new Map<string, number>();
  const before = new Map<number, Version[]>();
  const find = (id: number) => {
    const one = now.subjects.find((one) => one.id === id);
    if (one === undefined) throw new Error(`no record ${id}`);
    return one;
  };
  const routes: Record<string, object | ((body: unknown) => object)> = {
    "GET /subjects": () => ({ subjects: now.subjects }),
    "POST /subjects": (body) => {
      const { key, ...content } = body as Content & { key: string };
      const known = made.get(key);
      if (known !== undefined) return find(known);
      const one = subject(content.name, content);
      made.set(key, one.id);
      now.subjects = [...now.subjects, one];
      return one;
    },
  };
  routes["GET /subjects/links"] = () => ({ links: now.links });
  routes["POST /subjects/links"] = (body) => {
    now.links = [...now.links, { id: ++ids, ...(body as StoredLink) }];
    return { links: now.links };
  };
  for (const { id } of links)
    routes[`DELETE /subjects/links/${id}`] = () => {
      const newest = Math.max(...now.links.map((one) => one.id));
      const taken = now.links.filter((one) => one.id === id);
      now.links = now.links.filter((one) => one.id !== id);
      return {
        links: now.links,
        newest,
        taken: taken.map(({ from_id, to_id, kind, words }) => ({ from_id, to_id, kind, words })),
      };
    };
  routes["POST /subjects/links/put-back"] = (body) => {
    const back = (body as { links: StoredLink[] }).links;
    now.links = [...now.links, ...back.map((one) => ({ id: ++ids, ...one }))];
    return { links: now.links };
  };
  routes["GET /tags"] = { pieces: [] };
  const put = (id: number, change: Partial<Subject>) => {
    const one = { ...find(id), ...change };
    now.subjects = now.subjects.map((other) => (other.id === id ? one : other));
    return one;
  };
  /** As someone else would, in another window. */
  const save = (id: number, change: Partial<Content>) => {
    const { kind, thing, name, published = "", others, note, facts = {}, revision } = find(id);
    before.set(id, [
      {
        ...{ kind, thing, name, published, others, note, facts, revision },
        ...{ created_at: "2026-12-30T10:00:00Z", by: "Test Admin" },
      },
      ...(before.get(id) ?? []),
    ]);
    return put(id, { ...change, revision: revision + 1 });
  };
  function addRoutes(id: number) {
    routes[`PUT /subjects/${id}`] = (body) => {
      const { revision, ...content } = body as Content & { revision: number };
      const one = find(id);
      if (one.removed || one.merged_into !== null) return refusal(409, "subject_removed");
      if (isSame(one, content)) return one;
      if (one.revision !== revision) return refusal(409, "subject_changed");
      return save(id, content);
    };
    routes[`GET /subjects/${id}/versions`] = () => before.get(id) ?? [];
    routes[`POST /subjects/${id}/remove`] = () => put(id, { removed: true });
    routes[`POST /subjects/${id}/put-back`] = () => put(id, { removed: false });
    routes[`POST /subjects/${id}/merge`] = (body) => {
      const { into } = body as { into: number };
      const [goes, stays] = [find(id), find(into)];
      if (goes.removed) return refusal(409, "subject_removed");
      if (stays.removed || into === id) return refusal(409, "cannot_merge");
      save(into, {
        others: [...stays.others, { name: goes.name, points: false }, ...goes.others],
        note: [stays.note, goes.note && `${goes.name}\n${goes.note}`].filter(Boolean).join("\n\n"),
        facts: goes.facts ?? {}, // the real one puts both together
      });
      return put(id, { merged_into: into });
    };
    routes[`POST /subjects/${id}/unmerge`] = () => put(id, { merged_into: null });
  }
  for (const { id } of start) addRoutes(id);
  // Also of those that are made later, as fakeServer copies the routes at the beginning.
  for (let more = 1; more <= 20; more += 1) addRoutes(ids + more);
  return { now, find, save, put, routes };
}
