/** The sources of the book, shared by the screens that show them. */

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { codeOf, isEnded, useMe, useSession } from "../session";
import { useOnce } from "../useOnce";
import { isOnlyHere } from "./drafts";
import { sourcesServer } from "./server";
import type { Content, Edition, Kind, PieceNotes, Source, Version } from "./types";
import { FromZotero } from "./zotero";

/** What was done last, and the source with which it can be undone. */
interface News {
  words: string;
  undo?: number;
}

interface Shared {
  /** All of them, also those that were removed. Null until they are read. */
  sources: Source[] | null;
  edition: Edition;
  /** The code of what went wrong with reading them. */
  error: string | null;
  /** Whether they are being read. */
  busy: boolean;
  /** Answers with them as they are now, or with null if they cannot be read. */
  reload: () => Promise<Source[] | null>;
  // Each of these throws an ApiError if it is not done.
  make: (key: string, content: Content) => Promise<Source>;
  save: (id: number, revision: number, content: Content) => Promise<Source>;
  remove: (id: number) => Promise<Source>;
  putBack: (id: number) => Promise<Source>;
  setEdition: (edition: Edition) => Promise<void>;
  versions: (id: number) => Promise<Version[]>;
  /** What the texts cite, and where they need a source. Null until it is read: see bookNotes.ts. */
  notes: PieceNotes[] | null;
  /** The code of what went wrong with reading that last. */
  notesError: string | null;
  /** Answers with them as they are now, or throws. */
  readNotes: () => Promise<PieceNotes[]>;
  /** What the list was narrowed to, for whoever comes back to it. */
  narrowed: { words: string; kind: Kind | "" };
  narrow: (to: { words: string; kind: Kind | "" }) => void;
  /** The file from Zotero that is being brought in, if there is one. */
  fromZotero: FromZotero;
  news: News | null;
  tell: (news: News | null) => void;
}

const Context = createContext<Shared | null>(null);

/** Before the window closes over words that are nowhere else, on every page. */
const askToStay = (event: BeforeUnloadEvent) => {
  if (isOnlyHere()) event.preventDefault();
};

/** Those that are the same stay the same objects, so that a form that shows one stays as it is. */
function renewed(before: Source[] | null, now: Source[]): Source[] {
  const known = new Map(before?.map((one) => [one.id, one]));
  return now.map((one) => {
    const old = known.get(one.id);
    return old !== undefined && JSON.stringify(old) === JSON.stringify(one) ? old : one;
  });
}

export function SourcesProvider({ children }: { children: ReactNode }) {
  const { user_key } = useMe();
  const { state: session, ended, hold } = useSession();
  const [server] = useState(() => sourcesServer(user_key));
  const [sources, setSources] = useState<Source[] | null>(null);
  const [edition, showEdition] = useState<Edition>("18");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [narrowed, narrow] = useState<Shared["narrowed"]>({ words: "", kind: "" });
  const [news, tell] = useState<News | null>(null);
  const [notes, setNotes] = useState<PieceNotes[] | null>(null);
  const [notesError, setNotesError] = useState<string | null>(null);
  const notesTurn = useRef(0);
  const reading = useRef<Promise<Source[] | null> | null>(null);
  // How many changes were sent or answered. An answer to reading from before one is too old.
  const changes = useRef(0);

  useEffect(() => hold(() => isOnlyHere(user_key), { asksItself: true }), [hold, user_key]);
  useEffect(() => {
    window.addEventListener("beforeunload", askToStay); // and it stays there
  }, []);

  const read = async (): Promise<Source[] | null> => {
    setBusy(true);
    try {
      let asked: number;
      let answer: Awaited<ReturnType<typeof server.read>>;
      do {
        asked = changes.current;
        answer = await server.read();
      } while (asked !== changes.current);
      const now = answer.sources;
      setSources((before) => renewed(before, now));
      showEdition(answer.edition);
      setError(null);
      return now;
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
  const readNotes = async (): Promise<PieceNotes[]> => {
    const mine = ++notesTurn.current; // an answer that comes late is not shown over a newer one
    try {
      const { pieces } = await server.notes();
      if (mine === notesTurn.current) {
        setNotes(pieces);
        setNotesError(null);
      }
      return pieces;
    } catch (cause) {
      const code = codeOf(cause);
      if (mine === notesTurn.current && !isEnded(code)) setNotesError(code);
      throw cause;
    }
  };
  const change = async <T,>(work: Promise<T>, show: (answer: T) => void): Promise<T> => {
    changes.current += 1;
    try {
      const answer = await work;
      show(answer);
      return answer;
    } finally {
      changes.current += 1;
    }
  };
  const showAll = (ones: Source[]) => {
    const ids = new Set(ones.map(({ id }) => id));
    setSources((all) => all && [...all.filter(({ id }) => !ids.has(id)), ...ones]);
  };
  const showOne = (one: Source) => {
    showAll([one]);
  };
  // Of what is above it uses only what stays the same from one render to the next.
  const [fromZotero] = useState(
    () =>
      new FromZotero({
        look: async (items) => (await server.lookAt(items)).found,
        make: async (added) =>
          (
            await change(server.makeAll(added), (answer) => {
              showAll(answer.sources);
            })
          ).sources,
      }),
  );
  // The file is only in this window.
  useEffect(
    () =>
      hold(
        () => {
          const { is } = fromZotero.now();
          return is !== "none" && is !== "done";
        },
        { asksItself: true },
      ),
    [hold, fromZotero],
  );
  useEffect(() => {
    const ask = (event: BeforeUnloadEvent) => {
      if (fromZotero.atRisk() !== null) event.preventDefault();
    };
    window.addEventListener("beforeunload", ask);
    return () => {
      window.removeEventListener("beforeunload", ask);
    };
  }, [fromZotero]);
  // Here and not on its screen, as it goes on while another one is looked at.
  const isIn = session.status === "in" && session.expired === undefined;
  useEffect(() => {
    if (isIn) fromZotero.resume();
  }, [isIn, fromZotero]);
  const latest = useRef(ended);
  useEffect(() => {
    latest.current = ended;
  });
  useEffect(
    () =>
      fromZotero.subscribe(() => {
        const { error } = fromZotero.now();
        if (error !== null && isEnded(error)) latest.current(error);
      }),
    [fromZotero],
  );

  const shared: Shared = {
    ...{ sources, edition, error, busy, narrowed, narrow, news, tell },
    ...{ notes, notesError, readNotes, fromZotero },
    reload: () => (reading.current ??= read()),
    make: (key, content) => change(server.make(key, content), showOne),
    save: (id, revision, content) => change(server.save(id, revision, content), showOne),
    remove: (id) => change(server.remove(id), showOne),
    putBack: (id) => change(server.putBack(id), showOne),
    setEdition: async (chosen) => {
      await change(server.setEdition(chosen), (answer) => {
        showEdition(answer.edition);
      });
    },
    versions: server.versions,
  };
  return <Context value={shared}>{children}</Context>;
}

/** Null where there are no sources, as before the recovery code is saved. */
export const useFromZotero = () => useContext(Context)?.fromZotero ?? null;

/**
 * The sources, asked for anew whenever a screen that uses them opens, or once it has something to
 * use them for.
 */
export function useSources(isWanted = true): Shared {
  const shared = useContext(Context);
  if (shared === null) throw new Error("useSources needs a SourcesProvider");
  useOnce(shared.reload, isWanted);
  return shared;
}
