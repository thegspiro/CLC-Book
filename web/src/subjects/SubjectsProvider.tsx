/** The records of people, places, and things, shared by the screens that show them. */

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError } from "../api";
import { codeOf, isEnded, useMe, useSession } from "../session";
import { useOnce } from "../useOnce";
import { isOnlyHere } from "./drafts";
import { endIn } from "./search";
import { subjectsServer } from "./server";
import type { Content, Kind, Subject, Version } from "./types";

/** What was done last, and the record with which it can be undone. */
interface News {
  words: string;
  undo?: number;
}

interface Shared {
  /** All of them, also those that were removed or merged: see isListed. Null until they are read. */
  subjects: Subject[] | null;
  /** The code of what went wrong with reading them. */
  error: string | null;
  /** Whether they are being read. */
  busy: boolean;
  /** Answers with them as they are now, or with null if they cannot be read. */
  reload: () => Promise<Subject[] | null>;
  /** The record that a tag with this number stands for now, or null if there is none. */
  endOf: (id: number) => Subject | null;
  // Each of these throws an ApiError if it is not done.
  /** The key is a newId(). The same again answers with the record that was made with it. */
  add: (key: string, content: Content) => Promise<Subject>;
  save: (id: number, revision: number, content: Content) => Promise<Subject>;
  remove: (id: number) => Promise<Subject>;
  putBack: (id: number) => Promise<Subject>;
  merge: (id: number, into: number) => Promise<void>;
  unmerge: (id: number) => Promise<Subject>;
  versions: (id: number) => Promise<Version[]>;
  /** What the list was narrowed to, for whoever comes back to it. */
  narrowed: { words: string; kind: Kind | "" };
  narrow: (to: { words: string; kind: Kind | "" }) => void;
  news: News | null;
  tell: (news: News | null) => void;
}

const Context = createContext<Shared | null>(null);

/** Before the window closes over words that are nowhere else, on every page. */
const askToStay = (event: BeforeUnloadEvent) => {
  if (isOnlyHere()) event.preventDefault();
};

/** The long texts are compared by themselves, as that is quick. */
const without = (one: Subject) =>
  JSON.stringify({ ...one, note: "", facts: { ...one.facts, story: "" } });
const isAlike = (one: Subject, other: Subject) =>
  one.note === other.note &&
  one.facts?.story === other.facts?.story &&
  without(one) === without(other);

/** Those that are the same stay the same objects, so that a form that shows one stays as it is. */
function renewed(before: Subject[] | null, now: Subject[]): Subject[] {
  const known = new Map(before?.map((one) => [one.id, one]));
  return now.map((one) => {
    const old = known.get(one.id);
    return old !== undefined && isAlike(old, one) ? old : one;
  });
}

export function SubjectsProvider({ children }: { children: ReactNode }) {
  const { user_key } = useMe();
  const { ended, hold } = useSession();
  const [server] = useState(() => subjectsServer(user_key));
  const [subjects, setSubjects] = useState<Subject[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [narrowed, narrow] = useState<Shared["narrowed"]>({ words: "", kind: "" });
  const [news, tell] = useState<News | null>(null);
  const reading = useRef<Promise<Subject[] | null> | null>(null);
  // How many changes were sent or answered. An answer to reading from before one is too old.
  const changes = useRef(0);

  useEffect(() => hold(() => isOnlyHere(user_key), { asksItself: true }), [hold, user_key]);
  useEffect(() => {
    window.addEventListener("beforeunload", askToStay); // and it stays there
  }, []);

  const read = async (): Promise<Subject[] | null> => {
    setBusy(true);
    try {
      let asked: number;
      let now: Subject[];
      do {
        asked = changes.current;
        ({ subjects: now } = await server.read());
      } while (asked !== changes.current);
      const latest = now;
      setSubjects((before) => renewed(before, latest));
      setError(null);
      return latest;
    } catch (cause) {
      const code = codeOf(cause);
      if (isEnded(code)) ended(code);
      else setError(code);
      return null;
    } finally {
      setBusy(false);
      reading.current = null;
    }
  };
  const reload = () => (reading.current ??= read());
  const change = async (work: Promise<Subject>): Promise<Subject> => {
    changes.current += 1;
    try {
      const answer = await work;
      setSubjects((all) => all && [...all.filter(({ id }) => id !== answer.id), answer]);
      return answer;
    } finally {
      changes.current += 1;
    }
  };

  /** For what a page offers by what it knows: if that is refused, it knows too little. */
  const orReload = async <T,>(work: Promise<T>): Promise<T> => {
    try {
      return await work;
    } catch (cause) {
      if (cause instanceof ApiError && [404, 409].includes(cause.status)) await reload();
      throw cause;
    }
  };

  const shared: Shared = {
    ...{ subjects, error, busy, reload, narrowed, narrow, news, tell },
    endOf: (id) => endIn(subjects ?? [], id),
    add: (key, content) => change(server.make(key, content)),
    save: (id, revision, content) => change(server.save(id, revision, content)),
    remove: (id) => orReload(change(server.remove(id))),
    putBack: (id) => change(server.putBack(id)),
    merge: async (id, into) => {
      await orReload(change(server.merge(id, into)));
      await reload(); // the other one has more names now
    },
    unmerge: (id) => change(server.unmerge(id)),
    versions: server.versions,
  };
  return <Context value={shared}>{children}</Context>;
}

/**
 * The records, asked for anew whenever a screen that uses them opens, or once it has something to
 * use them for. What is inside such a screen asks for nothing: useSubjects(false). The server gives them only to those who may work in a chapter.
 */
export function useSubjects(isWanted = true): Shared {
  const shared = useContext(Context);
  if (shared === null) throw new Error("useSubjects needs a SubjectsProvider");
  useOnce(shared.reload, isWanted);
  return shared;
}
