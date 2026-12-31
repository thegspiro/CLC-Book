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

interface Place {
  /** All that guests wrote. */
  every: Listed;
  load: () => Promise<void>;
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
}

const Context = createContext<Place | null>(null);
const PATH = "/sharing/comments";
const DRAFTS = "comment-replies";
const nothing: Listed = { comments: null, error: null };

type Drafts = Readonly<Record<string, Draft>>;

function keptDrafts(userKey: string): Drafts {
  const kept = recall(DRAFTS, userKey);
  if (typeof kept !== "object" || kept === null) return {};
  return Object.fromEntries(Object.entries(kept).filter(([, one]) => isDraft(one)));
}

function isDraft(kept: unknown): kept is Draft {
  if (typeof kept !== "object" || kept === null) return false;
  const { key, said, isOpen, wasSent } = kept as Partial<Record<keyof Draft, unknown>>;
  return (
    typeof key === "string" &&
    typeof said === "string" &&
    typeof isOpen === "boolean" &&
    typeof wasSent === "boolean"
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
  const [chapter, setChapter] = useState<Place["chapter"]>({ ...nothing, piece: null });
  const [asked, setAsked] = useState<ReadonlyMap<number, Asked>>(new Map());
  const [drafts, setDrafts] = useState(() => keptDrafts(user_key));
  // As they are now, also for what goes on after an answer.
  const latest = useRef(drafts);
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
    const comments = await read(PATH, (error) => {
      setEvery((now) => ({ ...now, error }));
    });
    if (comments !== null) setEvery({ comments, error: null });
  };
  const loadChapter = async (piece: number) => {
    open.current = piece;
    setChapter({ ...nothing, piece });
    const comments = await read(`${PATH}?piece_id=${piece}`, (error) => {
      if (open.current === piece) setChapter({ ...nothing, piece, error });
    });
    if (comments !== null && open.current === piece) setChapter({ comments, error: null, piece });
  };

  const setDraft = (id: number, draft: Draft | null) => {
    const others = Object.entries(latest.current).filter(([key]) => key !== `${id}`);
    latest.current = Object.fromEntries(draft === null ? others : [...others, [`${id}`, draft]]);
    setDrafts(latest.current);
    // Only words are worth keeping.
    const kept = Object.entries(latest.current).filter(([, { said }]) => said.trim() !== "");
    remember(DRAFTS, user_key, kept.length === 0 ? null : Object.fromEntries(kept));
  };
  const draftNow = (id: number) => latest.current[id] ?? newDraft();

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
    openChapter: (piece) => {
      if (open.current !== piece) void loadChapter(piece);
    },
    askedOf: (id) => asked.get(id),
    draftOf: (id) => drafts[id] ?? { ...{ key: "", said: "", isOpen: false, wasSent: false } },
    change: (id, what) => {
      const last = draftNow(id);
      const next = { ...last, ...what };
      // The server may have it as it was, and would not take other words for the same reply.
      if (last.wasSent && next.said !== last.said) {
        next.key = crypto.randomUUID();
        next.wasSent = false;
      }
      setDraft(id, next);
      if (asked.get(id)?.work === "reply" && !running.current.has(id)) tell(id, null);
    },
    reply: async (id) => {
      const draft = draftNow(id);
      if (running.current.has(id)) return false;
      setDraft(id, { ...draft, wasSent: true });
      const { key, said } = draft;
      const isSent = await run(id, "reply", () =>
        api.post<GuestComment>(`${PATH}/${id}/replies`, { key, said: said.trim() }),
      );
      // What was typed meanwhile is another reply, which stays.
      if (isSent && latest.current[id]?.key === key) setDraft(id, null);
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
  };
  return <Context value={place}>{children}</Context>;
}

/** Only an admin has them. */
export function useComments(): Place {
  const place = useContext(Context);
  if (place === null) throw new Error("useComments needs a CommentsProvider");
  return place;
}
