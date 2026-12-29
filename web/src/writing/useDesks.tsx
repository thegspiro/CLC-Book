/** The desks of whoever is signed in, and what the browser tells them. */

import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { api } from "../api";
import { useComeBack } from "../screens/SignInAgain";
import { useMe, useSession, type Me } from "../session";
import { createDesks, type Desks, type News } from "./desks";
import { deviceName } from "./device";
import { browser, onlyHere } from "./browser";
import { plainWords } from "./copyWords";
import { realClock } from "./saving";
import { writingServer } from "./server";
import { typedAhead } from "./typedAhead";
import type { Doc } from "./types";
import { unsaved } from "./unsaved";

/** Only the writing screen knows, and what a text may hold is loaded with it. */
const canShow = async (text: Doc) => {
  try {
    return (await import("./canShow")).canShow(text);
  } catch {
    return false; // it then goes to the earlier versions
  }
};

/** With whose they are. */
const open = new Map<Desks, string>();
/**
 * The one question before the window closes, on every page, also after signing out, or for whoever
 * is signed in after someone else: over texts, letters that no text has taken, and what was typed
 * in the outline and beside a text.
 */
const askToStay = (event: BeforeUnloadEvent) => {
  const theirs = new Set(open.values());
  const ofOthers = [...onlyHere.values()].some(({ user }) => !theirs.has(user));
  if (
    ofOthers ||
    [...open.keys()].some((desks) => desks.isAtRisk()) ||
    typedAhead.isHolding() ||
    [...unsaved.values()].some((one) => one.isAtRisk())
  )
    event.preventDefault();
};

/** Whether nothing of anybody waits to be saved in this window. */
export const isAllSaved = () =>
  onlyHere.size === 0 &&
  [...open.keys()].every((desks) => desks.isAllSaved()) &&
  !typedAhead.isHolding() &&
  ![...unsaved.values()].some((one) => one.isAtRisk());

const Context = createContext<Desks | null>(null);

export function DesksProvider({ children }: { children: ReactNode }) {
  const { user_key } = useMe();
  const { state, signedOut, ended, whenOther, hold } = useSession();
  const onEnded = useRef(ended);
  const [desks] = useState(() =>
    createDesks({
      ...{ user: user_key, device: deviceName(), clock: realClock, canShow },
      server: writingServer(user_key, deviceName()),
      drafts: browser.drafts(),
      ...{ onlyHere, locks: browser.locks(), isEmpty: (text) => plainWords(text).trim() === "" },
      signedOut: (code) => {
        onEnded.current(code);
      },
    }),
  );
  const comeBack = useComeBack(desks.keep);
  const onOther = useRef<() => void>(undefined);
  useLayoutEffect(() => {
    onEnded.current = ended;
    onOther.current = () => {
      api.get<Me>("/me").then(comeBack, () => {
        signedOut(true);
      });
    };
  });
  useLayoutEffect(() => whenOther(() => onOther.current?.()), [whenOther]);
  // The page that shows them would be gone, and with it the way to do something about them.
  useEffect(() => hold(desks.isAtRisk), [desks, hold]);

  const isGone = useRef(false);
  useEffect(() => {
    isGone.current = false;
    const close = () => {
      desks.hidden(true);
    };
    const hide = () => {
      if (document.visibilityState === "hidden") desks.hidden(false);
    };
    open.set(desks, user_key);
    window.addEventListener("beforeunload", askToStay); // and it stays there
    window.addEventListener("pagehide", close);
    window.addEventListener("online", desks.retry);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("pagehide", close);
      window.removeEventListener("online", desks.retry);
      document.removeEventListener("visibilitychange", hide);
      isGone.current = true;
      open.delete(desks);
      // StrictMode takes it away and back at once.
      queueMicrotask(() => {
        if (isGone.current) void desks.stop();
      });
    };
  }, [desks, user_key]);

  // At first, and whenever the person is back.
  const isHere = state.status === "in" && state.expired === undefined;
  useEffect(() => {
    if (isHere) desks.retry();
  }, [desks, isHere]);

  return <Context value={desks}>{children}</Context>;
}

export function useDesks(): Desks {
  const desks = useContext(Context);
  if (desks === null) throw new Error("useDesks needs a DesksProvider");
  return desks;
}

export function useNews(): News {
  const desks = useDesks();
  return useSyncExternalStore(desks.watch, desks.news);
}
