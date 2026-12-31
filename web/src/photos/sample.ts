/** Made-up photos for the tests, and a stand-in for the part of the server that keeps them. */

import { hill, thomas, zoe } from "../subjects/sample";
import type {
  Content,
  Fill,
  Folder,
  FolderRun,
  FormerFile,
  Look,
  Photo,
  Used,
  Version,
} from "./types";
import { shortOf } from "./words";

export const said = (
  text: string,
  ...marks: ("bold" | "italic")[]
): Content["caption"][number] => ({
  ...{ type: "text", text },
  ...(marks.length > 0 && { marks: marks.map((type) => ({ type })) }),
});

export const photo = (id: number, more: Partial<Photo> = {}): Photo => ({
  ...{ id, revision: 1, file_name: `scan ${id}.jpg`, width: 1200, height: 800 },
  ...{
    file: "a1a1a1a1a1a1",
    state: "ready",
    problem: null,
    removed: false,
    updated_at: "2026-12-30T10:00:00Z",
  },
  ...{ caption: [], credit: "", taken: null, place_id: null, people: [], permission: "", note: "" },
  ...more,
});

/** The newest first, as the server sends them. */
export const some: Photo[] = [
  photo(17),
  photo(16, { state: "waits", width: null, height: null }),
  photo(15, {
    caption: [said("The choir in front of "), said("the old hall", "italic")],
    ...{ credit: "Émile Example", taken: { "date-parts": [[1951, 6]] } },
    ...{ people: [thomas.id, zoe.id], place_id: hill.id, revision: 3 },
  }),
  photo(14),
  photo(13, { state: "faulty", problem: "photo_damaged", width: null, height: null }),
  photo(12, { caption: [said("A picnic by the river")] }),
  photo(11, { caption: [said("Taken out")], removed: true }),
];

/** Photo 15 stands in one chapter. */
export const usedOnce: Used = {
  15: [{ piece_id: 3, block_id: "a1b2c3d4e5f6", section_id: null }],
};

/** 2,000 photos of 10 MB, of which none is in the library. */
export const folder: Folder = {
  ...{ folder: "/mnt/cache/appdata/book/uploads/incoming", photos: 2_000, new: 2_000 },
  ...{ bytes: 20_000_000_000, needed: 21_200_000_000, free: 300_000_000_000, fits: true },
};
export const folderRun = (more: Partial<FolderRun> = {}): FolderRun => ({
  ...{ state: "running", problem: null, files: 2_000, done: 0, new: 0, there: 0, not_taken: 0 },
  ...{ early: 0, troubles: [], replaced: [], started_at: "2026-12-30T10:00:00Z" },
  ...more,
});

const refusal = (status: number, error: string, more: object = {}) => ({ status, error, ...more });
const same = (one: unknown, other: unknown) => JSON.stringify(one) === JSON.stringify(other);

const contentOf = ({ caption, credit, taken, place_id, people, permission, note }: Content) => ({
  ...{ caption, credit, taken, place_id, people, permission, note },
});

/** Answers as the server does, for fakeServer. */
export function photosModel(start: Photo[] = some, used: Used = usedOnce) {
  const now = { photos: start, used, folder, run: null as FolderRun | null };
  const before = new Map<number, Version[]>();
  /** By the number of the upload, for a file that is there already. */
  const twice = new Map<number, number>();
  const made = new Map<string, number>();
  const files = new Map<number, FormerFile[]>();
  /** By the number of the upload, what the server finds in the file. Else it is a fine one. */
  const sent = new Map<number, Partial<Look>>();
  const find = (id: number) => {
    const one = now.photos.find((one) => one.id === id);
    if (one === undefined) throw new Error(`no photo ${id}`);
    return one;
  };
  const put = (id: number, change: Partial<Photo>) => {
    const one = { ...find(id), ...change };
    now.photos = now.photos.map((other) => (other.id === id ? one : other));
    return one;
  };
  /** As someone else would, in another window. */
  const save = (id: number, change: Partial<Content>) => {
    const one = find(id);
    const { revision } = one;
    before.set(id, [
      { ...contentOf(one), revision, created_at: "2026-12-30T10:00:00Z", by: "Test Admin" },
      ...(before.get(id) ?? []),
    ]);
    return put(id, { ...change, revision: revision + 1 });
  };
  const changes = new Map<string, object>();
  const routes: Record<string, object | ((body: unknown) => object | Promise<object>)> = {
    "GET /photos": () => ({ photos: now.photos.map(shortOf) }),
    "GET /photos/used": () => now.used,
    "GET /photos/folder": () => ({ ...now.folder, run: now.run }),
    "GET /photos/folder/run": () => ({ run: now.run }),
    "POST /photos/folder/take-in": () => {
      if (now.run?.state !== "running") now.run = folderRun({ files: null });
      return { run: now.run };
    },
    "POST /photos/folder/stop": () => {
      if (now.run?.state === "running") now.run = { ...now.run, state: "stopped" };
      return { run: now.run };
    },
    "POST /photos/change": (body) => {
      const { key, photos, set, add_people = [], remove_people = [] } = body as Fill;
      const done = changes.get(key);
      if (done !== undefined) return done;
      const those = photos.map(({ id }) => find(id));
      if (those.some(({ removed }) => removed)) return refusal(409, "photo_removed");
      if (photos.some(({ id, revision }) => find(id).revision !== revision))
        return refusal(409, "photo_changed");
      const changed = those.flatMap((one) => {
        const people = [...new Set([...one.people, ...add_people])];
        const next = {
          ...{ ...contentOf(one), ...set },
          people: people.filter((id) => !remove_people.includes(id)),
        };
        return same(contentOf(one), next) ? [] : [save(one.id, next)];
      });
      const answer = { photos: changed.map(({ id, revision }) => ({ id, revision })) };
      changes.set(key, answer);
      return answer;
    },
    "POST /photos/change/undo": (body) => {
      const { photos } = body as Pick<Fill, "photos">;
      const its = photos.filter(({ id, revision }) => find(id).revision === revision);
      const back = its.map(({ id }) => {
        const content = contentOf(before.get(id)?.[0] as Version);
        return save(id, content);
      });
      return {
        photos: back.map(({ id, revision }) => ({ id, revision })),
        left: photos.length - back.length,
      };
    },
    "POST /photos": (body) => {
      const { key, upload_id } = body as { key: string; upload_id: number };
      const there = twice.get(upload_id);
      if (there !== undefined) return { photo: find(there), was_there: true };
      const known = made.get(key);
      if (known !== undefined) return { photo: find(known), was_there: false };
      const id = Math.max(0, ...now.photos.map((one) => one.id)) + 1;
      const one = photo(id, { state: "waits", width: null, height: null });
      made.set(key, id);
      now.photos = [one, ...now.photos];
      return { photo: one, was_there: false };
    },
  };
  const addRoutes = (id: number) => {
    routes[`GET /photos/${id}`] = () =>
      now.photos.find((one) => one.id === id) ?? refusal(404, "not_found");
    routes[`PUT /photos/${id}`] = (body) => {
      const { revision, ...content } = body as Content & { revision: number };
      const one = find(id);
      if (one.removed) return refusal(409, "photo_removed");
      if (same(contentOf(one), contentOf(content))) return one;
      if (one.revision !== revision) return refusal(409, "photo_changed");
      return save(id, content);
    };
    routes[`GET /photos/${id}/versions`] = () => before.get(id) ?? [];
    routes[`GET /photos/${id}/files`] = () => files.get(id) ?? [];
    /** What a file is, and which photo has it, or why it can be none for this one. */
    const which = (of: Record<string, number>) => {
      const former = files.get(id)?.find((each) => each.id === of.file_id);
      const hidden = former?.hidden_photo_id ?? null;
      const other = now.photos.find(
        (each) => each.id === (of.photo_id ?? twice.get(of.upload_id ?? 0)),
      );
      const look: Look = {
        ...{ id: 60 + id, file: "b2b2b2b2b2b2", state: "ready", problem: null },
        ...{ file_name: "better.jpg", width: 3000, height: 2000 },
        ...sent.get(of.upload_id ?? 0),
        hides: other?.id ?? null,
      };
      const from = former ?? other;
      if (from !== undefined) {
        const { file_name, width, height } = from;
        Object.assign(look, { file_name, width, height });
      }
      const why =
        other !== undefined && other.id in now.used
          ? refusal(409, "file_in_book", { photo_id: other.id })
          : null;
      return { former, hidden, other, look, why };
    };
    routes[`POST /photos/${id}/files/look`] = (body) => {
      const { look, why } = which(body as Record<string, number>);
      return why ?? look;
    };
    routes[`POST /photos/${id}/files`] = (body) => {
      const { agreed, ...of } = body as { agreed: boolean } & Record<string, number>;
      const { former, hidden, other, look, why } = which(of);
      if (why !== null) return why;
      if (look.state !== "ready") return refusal(409, look.problem ?? "file_not_seen");
      const one = find(id);
      const formers = files.get(id) ?? [];
      if (other !== undefined && !agreed)
        return refusal(409, "file_is_photo", { photo_id: other.id });
      if (other !== undefined) put(other.id, { removed: true });
      files.set(id, [
        {
          ...{ id: formers.length + 40, file_name: one.file_name, width: one.width },
          ...{ height: one.height, bytes: 9, by: "Test Admin", hidden_photo_id: other?.id ?? null },
          replaced_at: "2026-12-30T10:00:00Z",
        },
        ...formers.filter((each) => each !== former),
      ]);
      if (hidden !== null) put(hidden, { removed: false });
      const { file_name, width, height } = look;
      const file = `${id}${file_name}`.replace(/\W/g, "").padEnd(12, "0").slice(0, 12);
      return put(id, { file_name, width, height, file, state: "ready", problem: null });
    };
    routes[`POST /photos/${id}/remove`] = () => put(id, { removed: true });
    routes[`POST /photos/${id}/try-again`] = () => put(id, { state: "waits", problem: null });
    routes[`POST /photos/${id}/put-back`] = () => put(id, { removed: false });
  };
  // Also of those that are added later, as fakeServer copies the routes at the beginning.
  for (let id = 1; id <= Math.max(0, ...start.map((one) => one.id)) + 5; id += 1) addRoutes(id);
  return { now, find, save, put, twice, sent, routes };
}
