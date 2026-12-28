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
import { browser } from "./browser";
import { realClock } from "./saving";
import { schema } from "./schema";
import { writingServer } from "./server";
import type { Doc } from "./types";

/** Never shown with something missing: whoever then saved it would lose that. */
export function canShow(text: Doc): boolean {
  try {
    schema.nodeFromJSON(text).check();
    return true;
  } catch {
    return false;
  }
}

const Context = createContext<Desks | null>(null);

export function DesksProvider({ children }: { children: ReactNode }) {
  const { user_key } = useMe();
  const { state, signedOut } = useSession();
  const comeBack = useComeBack();
  const onSignedOut = useRef<(code: string) => void>(undefined);
  useLayoutEffect(() => {
    onSignedOut.current = (code) => {
      if (code !== "other_person") signedOut(true);
      else
        api.get<Me>("/me").then(comeBack, () => {
          signedOut(true);
        });
    };
  });
  const [desks] = useState(() =>
    createDesks({
      ...{ user: user_key, device: deviceName(), clock: realClock, canShow },
      server: writingServer(user_key, deviceName()),
      drafts: browser.drafts(),
      locks: browser.locks(),
      signedOut: (code) => onSignedOut.current?.(code),
    }),
  );

  const isGone = useRef(false);
  useEffect(() => {
    isGone.current = false;
    const ask = (event: BeforeUnloadEvent) => {
      if (desks.isAtRisk()) event.preventDefault();
    };
    const close = () => {
      desks.hidden(true);
    };
    const hide = () => {
      if (document.visibilityState === "hidden") desks.hidden(false);
    };
    window.addEventListener("beforeunload", ask);
    window.addEventListener("pagehide", close);
    window.addEventListener("online", desks.retry);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.removeEventListener("beforeunload", ask);
      window.removeEventListener("pagehide", close);
      window.removeEventListener("online", desks.retry);
      document.removeEventListener("visibilitychange", hide);
      isGone.current = true;
      // StrictMode takes it away and back at once.
      queueMicrotask(() => {
        if (isGone.current) void desks.stop();
      });
    };
  }, [desks]);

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
