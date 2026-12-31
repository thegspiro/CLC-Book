/**
 * What guests wrote, and what is asked to be done with it. It is here for all screens, so that a
 * reply that is being written is the same beside the chapter and in the list, and neither it nor
 * what became of a press is lost when a screen or a sheet closes.
 */

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router";
import { apiFor } from "../api";
import { codeOf, isEnded, useMe, useSession } from "../session";
import { recall, remember } from "../stored";
import type { Draft, GuestComment } from "./types";

export type Work = "reply" | "deal with" | "delete" | "delete reply";

/** The last thing that was asked for with a comment, if it is not done. */
export interface Asked {
  work: Work;
  /** Why it was not done, or null while it is on its way. */
  code: string | null;
}

interface Listed {
  /** Null until they are known. */
  comments: readonly GuestComment[] | null;
  /** The code of what went wrong with reading them last. */
  error: string | null;
}

/** A reply that is not sent, to a comment that is not there any more. */
export interface Lost {
  id: number;
  said: string;
  name?: string | undefined;
}

interface Place {
  /** All that guests wrote. */
  every: Listed;
  load: () => Promise<void>;
  /** Only once all comments are known, and without those whose comment is still shown. */
  lost: readonly Lost[];
  /** Whether a reply to any comment is not sent. */
  hasUnsent: boolean;
  /** The same for the chapter that is open. */
  chapter: Listed & { piece: number | null };
  /** Asks for them once, also if the panel with them is closed and opened again. */
  openChapter: (piece: number) => void;
  loadChapter: (piece: number) => Promise<void>;
  askedOf: (id: number) => Asked | undefined;
  draftOf: (id: number) => Draft;
  change: (id: number, what: Partial<Pick<Draft, "said" | "isOpen">>) => void;
  // Each of these says whether it is done. They do not throw. One at a time for each comment.
  reply: (id: number) => Promise<boolean>;
  dealWith: (id: number, isDone: boolean) => Promise<boolean>;
  remove: (id: number) => Promise<boolean>;
  removeReply: (id: number, reply: number) => Promise<boolean>;
  /** Takes away one that was deleted elsewhere, with the reply that is not sent. */
  forget: (id: number) => void;
  /** Tells a screen reader, also once what was pressed is gone. */
  say: (words: string) => void;
}

const Context = createContext<Place | null>(null);
const PATH = "/sharing/comments";
const DRAFTS = "comment-replies";
const SAY_MS = 100;
const nothing: Listed = { comments: null, error: null };

type Drafts = Readonly<Record<string, Draft>>;

function keptDrafts(userKey: string): Drafts {
  const kept = recall(DRAFTS, userKey);
  if (typeof kept !== "object" || kept === null) return {};
  return Object.fromEntries(Object.entries(kept).filter(([, one]) => isDraft(one)));
}

function isDraft(kept: unknown): kept is Draft {
  if (typeof kept !== "object" || kept === null) return false;
  const { key, said, isOpen, wasSent, name } = kept as Partial<Record<keyof Draft, unknown>>;
  return (
    typeof key === "string" &&
    typeof said === "string" &&
    typeof isOpen === "boolean" &&
    typeof wasSent === "boolean" &&
    (name === undefined || typeof name === "string")
  );
}

const newDraft = (): Draft => ({
  ...{ key: crypto.randomUUID(), said: "", isOpen: false, wasSent: false },
});

export function CommentsProvider({ children }: { children: ReactNode }) {
  const { user_key } = useMe();
  const { ended } = useSession();
  const { pathname } = useLocation();
  const [every, setEvery] = useState(nothing);
  const [lost, setLost] = useState<readonly number[]>([]);
  const [chapter, setChapter] = useState<Place["chapter"]>({ ...nothing, piece: null });
  const [asked, setAsked] = useState<ReadonlyMap<number, Asked>>(new Map());
  const [drafts, setDrafts] = useState(() => keptDrafts(user_key));
  // As they are now, also for what goes on after an answer.
  const latest = useRef(drafts);
  /** Null until there was something to say. */
  const [said, setSaid] = useState<string | null>(null);
  const saying = useRef<ReturnType<typeof setTimeout>>(undefined);
  const running = useRef(new Set<number>());
  /** How many changes were sent or answered. A list that was asked for before one is too old. */
  const changes = useRef(0);
  const open = useRef<number | null>(null);
  const api = apiFor(user_key);

  // The next time the chapter is opened it is asked for anew.
  useEffect(() => {
    if (/^\/write\/(\d+)\/?$/.exec(pathname)?.[1] === `${open.current}`) return;
    open.current = null;
    setChapter({ ...nothing, piece: null });
  }, [pathname]);

  // Another window has changed what is stored. A field that is open here stays open.
  useEffect(() => {
    const hear = ({ key }: StorageEvent) => {
      if (key !== `clc.${DRAFTS}.${user_key}`) return;
      const stored = keptDrafts(user_key);
      const ids = new Set([...Object.keys(stored), ...Object.keys(latest.current)]);
      latest.current = Object.fromEntries(
        [...ids].map((id) => {
          const [here, there] = [latest.current[id], stored[id] ?? newDraft()];
          return [id, { ...there, isOpen: here?.isOpen ?? there.isOpen }];
        }),
      );
      setDrafts(latest.current);
    };
    window.addEventListener("storage", hear);
    return () => {
      window.removeEventListener("storage", hear);
    };
  }, [user_key]);

  /** Null if it cannot be read, which `fail` was told. */
  const read = async (
    path: typeof PATH | `${typeof PATH}?${string}`,
    fail: (code: string) => void,
  ) => {
    try {
      let before: number;
      let answer: { comments: GuestComment[] };
      do {
        before = changes.current;
        answer = await api.get<{ comments: GuestComment[] }>(path);
      } while (before !== changes.current);
      return answer.comments;
    } catch (cause) {
      const code = codeOf(cause);
      if (isEnded(code)) ended(code);
      fail(code);
      return null;
    }
  };
  const load = async () => {
    // One that is begun after this may be to a comment that is newer than the answer.
    const begun = Object.keys(latest.current).map(Number).filter(isUnsent);
    const comments = await read(PATH, (error) => {
      setEvery((now) => ({ ...now, error }));
    });
    if (comments === null) return;
    setLost(begun.filter((id) => !comments.some((one) => one.id === id)));
    setEvery((before) => ({
      comments: withDeleted(before.comments ?? [], comments),
      error: null,
    }));
  };
  const loadChapter = async (piece: number) => {
    open.current = piece;
    setChapter({ ...nothing, piece });
    const comments = await read(`${PATH}?piece_id=${piece}`, (error) => {
      if (open.current === piece) setChapter({ ...nothing, piece, error });
    });
    if (comments !== null && open.current === piece) setChapter({ comments, error: null, piece });
  };

  const isUnsent = (id: number) => (latest.current[id]?.said ?? "").trim() !== "";
  /**
   * With those that are gone although a reply to them is not sent, and those that are shown as
   * deleted until they are taken away. Each stays where it was.
   */
  const withDeleted = (before: readonly GuestComment[], now: readonly GuestComment[]) => {
    const all = [...now];
    before.forEach((one, at) => {
      if ((isUnsent(one.id) || one.isDeleted) && !now.some(({ id }) => id === one.id))
        all.splice(at, 0, { ...one, isDeleted: true });
    });
    return all;
  };

  /** Only this one is changed in what is stored, as another window may have changed the others. */
  const store = (id: number, draft: Draft | null) => {
    const { [`${id}`]: own, ...others } = keptDrafts(user_key);
    // Only words are worth keeping.
    const isKept = draft !== null && draft.said.trim() !== "";
    if (own === undefined && !isKept) return;
    const all = isKept ? { ...others, [`${id}`]: draft } : others;
    remember(DRAFTS, user_key, Object.keys(all).length === 0 ? null : all);
  };
  const show = (id: number, draft: Draft | null) => {
    const others = Object.entries(latest.current).filter(([key]) => key !== `${id}`);
    latest.current = Object.fromEntries(draft === null ? others : [...others, [`${id}`, draft]]);
    setDrafts(latest.current);
  };
  const setDraft = (id: number, draft: Draft | null) => {
    show(id, draft);
    store(id, draft);
  };
  const draftNow = (id: number) => latest.current[id] ?? newDraft();
  /** After it was sent. What was made of it meanwhile, here or in another window, is another one. */
  const sent = (id: number, { key, said }: Draft) => {
    const isIt = (one: Draft | undefined) => one?.key === key && one.said === said;
    const stored = keptDrafts(user_key)[id];
    if (stored !== undefined && !isIt(stored)) {
      if (isIt(latest.current[id])) show(id, stored);
    } else if (isIt(latest.current[id])) setDraft(id, null);
  };

  /** Puts what it is now in both lists, or takes it out. */
  const put = (id: number, turn: (one: GuestComment) => GuestComment | null) => {
    const renew = <T extends Listed>(listed: T): T => ({
      ...listed,
      comments:
        listed.comments?.flatMap((one) => (one.id === id ? (turn(one) ?? []) : one)) ?? null,
    });
    setEvery(renew);
    setChapter(renew);
  };
  const tell = (id: number, what: Asked | null) => {
    setAsked((all) => {
      const next = new Map(all);
      if (what === null) next.delete(id);
      else next.set(id, what);
      return next;
    });
  };
  /** `gone` is for what is no longer there: then it is as it was to be. */
  const run = async (
    id: number,
    work: Work,
    send: () => Promise<GuestComment | null>,
    gone?: (one: GuestComment) => GuestComment | null,
  ): Promise<boolean> => {
    if (running.current.has(id)) return false;
    running.current.add(id);
    changes.current += 1;
    tell(id, { work, code: null });
    try {
      const answer = await send();
      put(id, () => answer);
      tell(id, null);
      return true;
    } catch (cause) {
      const code = codeOf(cause);
      if (code === "not_found" && gone !== undefined) {
        put(id, gone);
        tell(id, null);
        return true;
      }
      if (code === "not_found") {
        put(id, (one) => ({ ...one, isDeleted: true }));
        tell(id, null);
        return false;
      }
      tell(id, { work, code });
      if (isEnded(code)) ended(code);
      return false;
    } finally {
      changes.current += 1;
      running.current.delete(id);
    }
  };

  const place: Place = {
    ...{ every, load, chapter, loadChapter },
    lost: lost.flatMap((id) => {
      const { said = "", name } = drafts[id] ?? {};
      const isShown = every.comments?.some((one) => one.id === id);
      return said.trim() === "" || isShown ? [] : { id, said, name };
    }),
    hasUnsent: Object.values(drafts).some(({ said }) => said.trim() !== ""),
    openChapter: (piece) => {
      if (open.current !== piece) void loadChapter(piece);
    },
    askedOf: (id) => asked.get(id),
    draftOf: (id) => drafts[id] ?? { ...{ key: "", said: "", isOpen: false, wasSent: false } },
    change: (id, what) => {
      const last = draftNow(id);
      const comment = [...(every.comments ?? []), ...(chapter.comments ?? [])].find(
        (one) => one.id === id,
      );
      const next = { ...last, ...what, ...(comment && { name: comment.name }) };
      // The server may have it as it was, and would not take other words for the same reply.
      if (last.wasSent && next.said !== last.said) {
        next.key = crypto.randomUUID();
        next.wasSent = false;
      }
      setDraft(id, next);
      if (asked.get(id)?.work === "reply" && !running.current.has(id)) tell(id, null);
    },
    reply: async (id) => {
      if (running.current.has(id)) return false;
      let draft = { ...draftNow(id), wasSent: true };
      setDraft(id, draft);
      const send = () =>
        api.post<GuestComment>(`${PATH}/${id}/replies`, {
          key: draft.key,
          said: draft.said.trim(),
        });
      const isSent = await run(id, "reply", async () => {
        try {
          return await send();
        } catch (cause) {
          if (codeOf(cause) !== "key_used") throw cause;
          // Another window has sent other words with it, so these are another reply.
          const isStill =
            latest.current[id]?.key === draft.key && latest.current[id].said === draft.said;
          draft = { ...draft, key: crypto.randomUUID() };
          if (isStill) setDraft(id, draft);
          return await send();
        }
      });
      if (isSent) sent(id, draft);
      return isSent;
    },
    dealWith: (id, dealt_with) =>
      run(id, "deal with", () =>
        api.post<GuestComment>(`${PATH}/${id}/dealt-with`, { dealt_with }),
      ),
    remove: async (id) => {
      const isDone = await run(
        id,
        "delete",
        async () => {
          await api.delete(`${PATH}/${id}`);
          return null;
        },
        () => null,
      );
      if (isDone) setDraft(id, null);
      return isDone;
    },
    removeReply: (id, reply) =>
      run(
        id,
        "delete reply",
        () => api.delete<GuestComment>(`${PATH}/${id}/replies/${reply}`),
        (one) => ({ ...one, replies: one.replies.filter((its) => its.id !== reply) }),
      ),
    forget: (id) => {
      put(id, () => null);
      setDraft(id, null);
    },
    say: (words) => {
      // Empty first, or the same words would not be told again.
      setSaid("");
      clearTimeout(saying.current);
      saying.current = setTimeout(setSaid, SAY_MS, words);
    },
  };
  return (
    <Context value={place}>
      {children}
      {said !== null && (
        <p className="sr-only" role="status">
          {said}
        </p>
      )}
    </Context>
  );
}

/** Only an admin has them. */
export function useComments(): Place {
  const place = useContext(Context);
  if (place === null) throw new Error("useComments needs a CommentsProvider");
  return place;
}
