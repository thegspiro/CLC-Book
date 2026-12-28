/** The outline of the book, shared by the screens that show it. */

import { createContext, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { api, ApiError } from "../api";
import { outlineMessage } from "../messages";
import { codeOf, useSession } from "../session";
import { useOnce } from "../useOnce";
import type { Change } from "./changes";
import type { OutlineData } from "./types";

/** The outline just before and just after a change, both as the server had it. */
export interface Outcome {
  before: OutlineData;
  after: OutlineData;
}

interface Shared {
  /** With the changes that are still on their way. Null until it is read. */
  outline: OutlineData | null;
  /** What went wrong last, in words. The next change clears it. */
  error: string | null;
  /** Whether a change is on its way. */
  busy: boolean;
  /** Shows it at once and sends it after those before it. Null if it was not made. */
  change: (change: Change) => Promise<Outcome | null>;
  reload: () => Promise<void>;
  clearError: () => void;
  /** Planning notes being written, by the id of their section or piece. */
  notes: Map<string, string>;
}

interface Job {
  change: Change;
  done: (outcome: Outcome | null) => void;
}

const Context = createContext<Shared | null>(null);

// Outside React, so that a session that ends does not take what was typed with it. Each person
// has their own.
export const unsavedNotes = new Map<string, Map<string, string>>();

function notesOf(userKey: string): Map<string, string> {
  const notes = unsavedNotes.get(userKey) ?? new Map<string, string>();
  unsavedNotes.set(userKey, notes);
  return notes;
}

/** Whether the next request would fail in the same way. */
const isDown = (error: unknown) =>
  !(error instanceof ApiError) || [0, 401, 429].includes(error.status) || error.status >= 500;

export function OutlineProvider({ children }: { children: ReactNode }) {
  const { state, signedOut } = useSession();
  const userKey = state.status === "in" ? state.me.user_key : "";
  const [server, setServer] = useState<OutlineData | null>(null);
  const [jobs, setJobs] = useState<readonly Job[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notes] = useState(() => notesOf(userKey));
  // The same as the state, for the work that goes on between two renders.
  const latest = useRef<OutlineData | null>(null);
  const waiting = useRef<readonly Job[]>([]);
  // Everything that is asked goes through here, one after another, so that no answer is older
  // than what is on the screen.
  const line = useRef<Promise<unknown>>(Promise.resolve());

  const inLine = <T,>(work: () => Promise<T>): Promise<T> => {
    const result = line.current.then(work);
    line.current = result;
    return result;
  };
  const show = (outline: OutlineData) => {
    latest.current = outline;
    setServer(outline);
  };
  const remove = (gone: readonly Job[]) => {
    waiting.current = waiting.current.filter((job) => !gone.includes(job));
    setJobs(waiting.current);
  };

  /** The code of what went wrong, if anything did. */
  const read = async (): Promise<string | null> => {
    try {
      show(await api.get<OutlineData>("/outline"));
      return null;
    } catch (cause) {
      const code = codeOf(cause);
      if (code === "not_signed_in") signedOut(true);
      return code;
    }
  };

  const make = async (job: Job): Promise<void> => {
    const before = latest.current;
    // Dropped, because the one before it could not reach the server.
    if (before === null || !waiting.current.includes(job)) {
      job.done(null);
      return;
    }
    const { change } = job;
    try {
      const after = await change.send();
      show(after);
      remove([job]);
      job.done({ before, after });
    } catch (cause) {
      const code = codeOf(cause);
      const down = isDown(cause);
      const dropped = down ? waiting.current : [job];
      if (code === "not_signed_in") signedOut(true);
      else await read(); // it may have been made all the same, or something else changed
      remove(dropped);
      const why = change.why?.(code, latest.current);
      const rest = dropped.length > 1 ? " What you did right after that was not saved either." : "";
      setError((why ?? `${change.failed} ${outlineMessage(code)}`) + rest);
      job.done(null);
    }
  };

  const outline = useMemo(
    () => server && jobs.reduce((now, { change }) => change.apply?.(now) ?? now, server),
    [server, jobs],
  );
  const shared: Shared = {
    outline,
    error,
    busy: jobs.length > 0,
    notes,
    change: (change) =>
      new Promise((done) => {
        const job = { change, done };
        waiting.current = [...waiting.current, job];
        setJobs(waiting.current);
        setError(null);
        void inLine(() => make(job));
      }),
    reload: () =>
      inLine(async () => {
        const code = await read();
        setError(code === null || code === "not_signed_in" ? null : outlineMessage(code));
      }),
    clearError: () => {
      setError(null);
    },
  };
  return <Context value={shared}>{children}</Context>;
}

/** The outline, asked for anew whenever a screen that uses it opens. */
export function useOutline(): Shared {
  const shared = useContext(Context);
  if (shared === null) throw new Error("useOutline needs an OutlineProvider");
  useOnce(shared.reload);
  return shared;
}
