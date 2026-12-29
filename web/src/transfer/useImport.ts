/** The Word file that is being brought in, from its first piece to the end. */

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ApiError } from "../api";
import { codeOf, isEnded, useMe, useSession } from "../session";
import { lookAt, isSameFile, Sending, sendings, type Progress } from "./sending";
import { importServer } from "./server";
import type { Import } from "./types";

const AGAIN_MS = 2_000;
/** Reading takes a minute at most. After this, something else may be the matter. */
const LONG_MS = 120_000;

const nothing = () => () => undefined;
const none = (): Progress | null => null;

export function useImport() {
  const { user_key } = useMe();
  const { state: session, ended, hold } = useSession();
  const [server] = useState(() => importServer(user_key));
  /** Undefined until it is known. */
  const [now, setNow] = useState<Import | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  /** Why it is not as the person left it. Said on whichever screen comes then. */
  const [why, setWhy] = useState<string | null>(null);
  const [sending, setSending] = useState<Sending | null>(null);
  const progress = useSyncExternalStore(sending?.subscribe ?? nothing, sending?.now ?? none);
  const [asked, setAsked] = useState(0);
  const [isLong, setLong] = useState(false);
  const [isVisible, setVisible] = useState(() => document.visibilityState !== "hidden");
  /** An older answer does not count. */
  const turn = useRef(0);

  const start = (sending: Sending) => {
    setSending(sendings.put(user_key, sending));
    sending.go();
  };
  const show = (found: Import | null) => {
    turn.current += 1;
    setNow(found);
    if (found?.state !== "sending") {
      sendings.drop(user_key);
      setSending(null);
      return;
    }
    const running = sendings.of(user_key, found.id);
    if (running !== null) {
      setSending(running);
      running.go();
    } else if (found.received === found.bytes) start(new Sending(server, found, null, false));
    else setSending(null);
  };
  /** How far it is now. Null also if that cannot be known. */
  const look = async (): Promise<Import | null> => {
    const mine = ++turn.current;
    try {
      const found = await server.current();
      if (mine !== turn.current) return found;
      setError(null);
      show(found);
      return found;
    } catch (cause) {
      const code = codeOf(cause);
      if (isEnded(code)) ended(code);
      else if (mine === turn.current) setError(code);
      return null;
    } finally {
      setAsked((before) => before + 1);
    }
  };
  const latest = useRef({ look, ended });
  useEffect(() => {
    latest.current = { look, ended };
  });

  useEffect(() => {
    const see = () => {
      setVisible(document.visibilityState !== "hidden");
    };
    document.addEventListener("visibilitychange", see);
    return () => {
      document.removeEventListener("visibilitychange", see);
    };
  }, []);
  const isIn = session.status === "in" && session.expired === undefined;
  useEffect(() => {
    if (isIn) void latest.current.look();
  }, [isIn]);

  const is = progress?.is;
  const isReading = now?.state === "reading";
  // Also while another window may be sending it, and when all of it is there and the server could
  // not be asked just then.
  const isAwaited = isReading || (now?.state === "sending" && (is === undefined || is === "done"));
  useEffect(() => {
    if (!isAwaited || !isVisible || !isIn) return;
    const timer = setTimeout(() => void latest.current.look(), AGAIN_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [isAwaited, isVisible, isIn, asked]);
  useEffect(() => {
    if (!isReading) return;
    const timer = setTimeout(() => {
      setLong(true);
    }, LONG_MS);
    return () => {
      clearTimeout(timer);
      setLong(false);
    };
  }, [isReading]);

  const ailment = progress?.error ?? null;
  // The file is only in this window: with the page it would be gone, and had to be chosen again.
  const isSending = is !== undefined && is !== "done" && is !== "stopped";
  useEffect(() => {
    if (!isSending) return;
    const letGo = hold();
    const ask = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", ask);
    return () => {
      letGo();
      window.removeEventListener("beforeunload", ask);
    };
  }, [isSending, hold]);

  // After the page is held, or it would go when the session ends.
  useEffect(() => {
    if (is === "done" || (is === "stopped" && ailment === "not_found")) void latest.current.look();
    else if (is === "paused") latest.current.ended(ailment ?? "not_signed_in");
  }, [is, ailment]);

  /** Begins with a new file. Fails with the code of what is wrong with it. */
  const begin = async (file: File): Promise<void> => {
    const wrong = await lookAt(file);
    if (wrong !== null) throw new ApiError(422, wrong);
    await beginLooked(file);
  };
  const beginLooked = async (file: File): Promise<void> => {
    setWhy(null);
    let made: Import;
    try {
      made = await server.begin(file.name, file.size);
    } catch (cause) {
      if (codeOf(cause) !== "import_exists") throw cause;
      // It may be this one, of which the answer was lost.
      const there = await look();
      if (there === null) throw cause;
      if (there.state !== "sending" || !isSameFile(file, there)) {
        setWhy("import_exists"); // the screen that was asked from is gone
        return;
      }
      start(new Sending(server, there, file, true));
      return;
    }
    turn.current += 1; // what is still being asked is about the one before
    setNow(made);
    start(new Sending(server, made, file, false));
  };
  const hide = async (): Promise<void> => {
    if (now === null || now === undefined) return;
    try {
      await server.discard(now.id);
    } catch (cause) {
      if (codeOf(cause) !== "not_found") {
        void look();
        throw cause;
      }
    }
    turn.current += 1;
  };
  /** Takes it back. What is there then may be the book that was brought in before. */
  const discard = async (): Promise<void> => {
    await hide();
    setWhy(null);
    if ((await look()) === null) show(null);
  };
  /** Sends this file instead. The one that is there goes only once this one can be sent. */
  const replace = async (file: File): Promise<void> => {
    const wrong = await lookAt(file);
    if (wrong !== null) throw new ApiError(422, wrong);
    await hide();
    try {
      await beginLooked(file);
    } catch (cause) {
      const code = codeOf(cause);
      if (isEnded(code)) ended(code);
      show(null);
      setWhy(code);
    }
  };
  return {
    ...{ server, now, error, why, progress, isLong, look, begin, discard, replace },
    /** What is known without asking. */
    show: (found: Import) => {
      setWhy(null);
      show(found);
    },
    tell: setWhy,
    /** Goes on with a file that was begun before the page was opened. False if it is another. */
    goOn: (file: File): boolean => {
      if (now === null || now === undefined || !isSameFile(file, now)) return false;
      start(new Sending(server, now, file, true));
      return true;
    },
    tryAgain: () => {
      if (now?.state === "sending" && sending === null) void look();
      else sending?.go();
    },
  };
}
export type Importing = ReturnType<typeof useImport>;
