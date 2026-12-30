/** The outline of the book, shared by the screens that show it. */

import { createContext, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { api, ApiError, apiFor } from "../api";
import { outlineMessage } from "../messages";
import { codeOf, isEnded, useSession } from "../session";
import { useOnce } from "../useOnce";
import type { Change } from "./changes";
import { keyOfMade, type Outcome } from "./tree";
import type { OutlineData } from "./types";
import { unsavedOf, type Unsaved } from "./unsaved";

interface Shared {
  /** With the changes that are still on their way. Null until it is read. */
  outline: OutlineData | null;
  /** What went wrong, in words. The next change clears it. */
  error: string | null;
  /** Whether nobody can tell if the change in `error` was made. Reading the outline tells. */
  uncertain: boolean;
  /** Whether a change is on its way. */
  busy: boolean;
  /** The rows that wait for the server, by their keys, and what is said there: "Moving". */
  waiting: ReadonlyMap<string, string>;
  /**
   * Shows it at once and sends it after those before it. Null if it was not made. `onMade` runs
   * before the answer is shown.
   */
  change: (change: Change, onMade?: (outcome: Outcome) => void) => Promise<Outcome | null>;
  /** Whether it could be read. */
  reload: () => Promise<boolean>;
  clearError: () => void;
  drafts: Unsaved;
}

interface Job {
  change: Change;
  onMade: ((outcome: Outcome) => void) | undefined;
  done: (outcome: Outcome | null) => void;
}

interface Doubt {
  job: Job;
  before: OutlineData;
  /** What was said about it. */
  words: string;
}

interface Failure {
  words: string;
  about: "reading" | "a change";
}

const Context = createContext<Shared | null>(null);

/** Whether the next request would fail in the same way. */
const isDown = (error: unknown) =>
  !(error instanceof ApiError) || [0, 401, 429].includes(error.status) || error.status >= 500;

/** Whether the server may have made the change all the same. Of `busy` it says itself that not. */
const isLost = (error: unknown) =>
  !(error instanceof ApiError) ||
  error.status === 0 ||
  (error.status >= 500 && error.code !== "busy");

/** A change that has lost its connection can take this much longer to be made. */
const LOOK_AGAIN_MS = 600;

export function OutlineProvider({ children }: { children: ReactNode }) {
  const { state, ended } = useSession();
  const userKey = state.status === "in" ? state.me.user_key : "";
  const [drafts] = useState(() => unsavedOf(userKey));
  /** Also for what is still sent after someone else has signed in. */
  const [own] = useState(() => apiFor(userKey));
  const [server, setServer] = useState<OutlineData | null>(null);
  const [jobs, setJobs] = useState<readonly Job[]>([]);
  const [failure, setFailure] = useState<Failure | null>(() =>
    drafts.lost === null ? null : { words: drafts.lost, about: "a change" },
  );
  // The same as the state, for the work that goes on between two renders.
  const latest = useRef<OutlineData | null>(null);
  const queue = useRef<readonly Job[]>([]);
  // The last change, if nobody could tell whether it was made, and the outline before it.
  const doubt = useRef<Doubt | null>(null);
  const [uncertain, setUncertain] = useState(false);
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
  const setQueue = (now: readonly Job[]) => {
    drafts.onTheirWay += now.length - queue.current.length;
    queue.current = now;
    setJobs(now);
  };
  const remove = (gone: readonly Job[]) => {
    setQueue(queue.current.filter((job) => !gone.includes(job)));
  };
  /** After what is already said, which nobody has had the time to read. */
  const say = (words: string) => {
    setFailure((now) => ({
      words: now?.about === "a change" ? `${now.words} ${words}` : words,
      about: "a change",
    }));
  };
  /** Says this in place of what was not certain, and leaves what else there is to read. */
  const settle = (doubtful: string, certain: string) => {
    setFailure((now) => {
      const said = now?.about === "a change" ? now.words : "";
      const words = said.includes(doubtful)
        ? said.replace(doubtful, () => certain)
        : `${said} ${certain}`;
      return words.trim() === "" ? null : { words: words.trim(), about: "a change" };
    });
  };
  const setDoubt = (now: Doubt | null) => {
    doubt.current = now;
    setUncertain(now !== null);
  };

  /** The code of what went wrong, if anything did. */
  const read = async (): Promise<string | null> => {
    try {
      show(await api.get<OutlineData>("/outline"));
      return null;
    } catch (cause) {
      return codeOf(cause);
    }
  };

  /** Drops these, and names each, with what was typed for it. */
  const drop = (gone: readonly Job[], first: string, code: string) => {
    const rest = gone.slice(1).map(({ change }) => change.failed("was not"));
    remove(gone);
    if (isEnded(code)) {
      drafts.lost = [first, ...rest, "You were signed out before that."].join(" ");
      say(drafts.lost); // for a page that stays
      ended(code);
    } else say([first, ...rest].join(" "));
  };

  const finish = (job: Job, outcome: Outcome) => {
    job.onMade?.(outcome);
    remove([job]);
    job.done(outcome);
  };

  const make = async (job: Job): Promise<void> => {
    // Dropped, because the one before it could not reach the server.
    if (latest.current === null || !queue.current.includes(job)) {
      job.done(null);
      return;
    }
    const { change } = job;
    const open = doubt.current;
    if (open !== null) {
      // First of all, what became of the one before. If this is the same again, it may be done.
      const again = open.job.change.key === change.key;
      const code = await read();
      if (code !== null) {
        const failed = change.failed(again ? "may not have been" : "was not");
        const words = `${failed} ${outlineMessage(code)}`;
        if (again) setDoubt({ ...open, words });
        drop(queue.current, words, code);
        job.done(null);
        return;
      }
      setDoubt(null);
      const made = open.job.change.made(open.before, latest.current);
      if (made && !again) open.job.onMade?.({ before: open.before, after: latest.current });
      if (made && again) {
        finish(job, { before: open.before, after: latest.current });
        return;
      }
      if (!made && !again) say(open.job.change.failed("was not"));
    }
    const before = latest.current;
    try {
      const after = await change.send(own);
      show(after);
      finish(job, { before, after, made: after.made && keyOfMade(after.made) });
    } catch (cause) {
      let code = codeOf(cause);
      const lost = isLost(cause);
      let problem = isEnded(code) ? code : await read();
      const isMade = () =>
        lost && problem === null && change.made(before, latest.current ?? before);
      if (lost && problem === null && !isMade()) {
        await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS));
        problem = await read();
      }
      if (isMade()) {
        finish(job, { before, after: latest.current });
        return;
      }
      if (problem === "not_signed_in") code = problem;
      const unknown = lost && problem !== null;
      const words = isEnded(code)
        ? change.failed(unknown ? "may not have been" : "was not")
        : (change.why?.(code, latest.current, cause instanceof ApiError ? cause.piece : null) ??
          `${change.failed(unknown ? "may not have been" : "was not")} ${outlineMessage(code)}`);
      if (unknown) setDoubt({ job, before, words });
      drop(isDown(cause) ? queue.current : [job], words, code);
      job.done(null);
    }
  };

  const outline = useMemo(
    () => server && jobs.reduce((now, { change }) => change.apply?.(now) ?? now, server),
    [server, jobs],
  );
  const waiting = useMemo(
    () =>
      new Map(jobs.flatMap(({ change: { waits } }) => (waits ? [[waits.row, waits.words]] : []))),
    [jobs],
  );
  const clearError = () => {
    drafts.lost = null;
    setFailure(null);
  };
  const shared: Shared = {
    outline,
    error: failure?.words ?? null,
    uncertain,
    busy: jobs.length > 0,
    waiting,
    drafts,
    change: (change, onMade) =>
      new Promise((done) => {
        const job = { change, onMade, done };
        setQueue([...queue.current, job]);
        clearError();
        void inLine(() => make(job));
      }),
    reload: () =>
      inLine(async () => {
        const code = await read();
        const open = doubt.current;
        if (code === "not_signed_in") ended(code);
        else if (code !== null)
          setFailure((now) =>
            now?.about === "a change" ? now : { words: outlineMessage(code), about: "reading" },
          );
        else if (open !== null && latest.current !== null) {
          const outcome = { before: open.before, after: latest.current };
          const made = open.job.change.made(outcome.before, outcome.after);
          setDoubt(null);
          if (made) open.job.onMade?.(outcome);
          settle(open.words, made ? "" : open.job.change.failed("was not"));
        } else setFailure((now) => (now?.about === "reading" ? null : now));
        return code === null;
      }),
    clearError,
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
