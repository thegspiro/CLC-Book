/**
 * What is shared, and what was asked to change of it. That goes on while another screen is looked
 * at, and what became of it is kept until somebody was told: a part that is still open to readers
 * must not look closed because its screen was left.
 */

import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useLocation } from "react-router";
import { apiFor } from "../api";
import { codeOf, isEnded, useMe, useSession } from "../session";
import { Button, ButtonLink } from "../ui/Button";
import { Float } from "../ui/Float";
import { useOnce } from "../useOnce";
import type { GuestPassword, Release, Shared, SharingData } from "./types";
import { failedWords } from "./words";

/** Each with what it is called on the screen. */
export type Work =
  | { kind: "take down"; one: Shared; name: string }
  | { kind: "publish"; release: Release; name: string }
  | { kind: "cancel"; password: GuestPassword; name: string };

/** Something that was asked for. */
export interface Asked {
  id: number;
  work: Work;
  isRunning: boolean;
  /** Why it was not done, or is not known to be. */
  error: string | null;
  /** The part that was published. */
  part_id: number | null;
}

interface Place {
  /** As the server has it. Null until that is known. */
  sharing: SharingData | null;
  error: string | null;
  load: () => Promise<void>;
  asked: readonly Asked[];
  // Each of these says why it was not done, or null. They do not throw.
  takeDown: (one: Shared, name: string) => Promise<string | null>;
  cancel: (password: GuestPassword) => Promise<string | null>;
  /** If it fails while `isTold`, whoever asked says so. */
  publish: (release: Release, name: string, isTold: RefObject<boolean>) => Promise<string | null>;
  /** Forgets what is over. */
  clear: () => void;
}

const Context = createContext<Place | null>(null);
const LIST = "/sharing";

/** Two that are about the same thing: only the later one counts. */
const subject = (work: Work) => {
  if (work.kind === "cancel") return `password ${work.password.id}`;
  const { piece_id, heading_id } = work.kind === "publish" ? work.release : work.one;
  return piece_id === null && work.kind === "take down"
    ? `part ${work.one.id}`
    : `${piece_id} ${heading_id ?? ""}`;
};

/** Also after an error, if the list says so by now, or if it was not there any more. */
function isDone({ work, error, isRunning }: Asked, sharing: SharingData | null): boolean {
  if (isRunning) return false;
  if (error === null) return true;
  if (work.kind === "take down")
    return error === "not_found" || !sharing?.parts.some(({ id }) => id === work.one.id);
  if (work.kind === "publish") return false;
  const now = sharing?.passwords.find(({ id }) => id === work.password.id);
  return now !== undefined && now.canceled_at !== null;
}

export function SharingProvider({ children }: { children: ReactNode }) {
  const { user_key } = useMe();
  const { ended } = useSession();
  const { pathname } = useLocation();
  const [sharing, setSharing] = useState<SharingData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asked, setAsked] = useState<readonly Asked[]>([]);
  /** The last time it was asked for, or changed here. An older answer does not count. */
  const turn = useRef(0);
  const ids = useRef(0);
  const api = apiFor(user_key);

  // What was told on the list is not told again.
  const before = useRef(pathname);
  useEffect(() => {
    if (before.current === LIST && pathname !== LIST) clear();
    before.current = pathname;
  }, [pathname]);
  const clear = () => {
    setAsked((all) => all.filter(({ isRunning }) => isRunning));
  };

  const load = async () => {
    const mine = ++turn.current;
    try {
      const answer = await api.get<SharingData>("/sharing");
      if (mine !== turn.current) return;
      setSharing(answer);
      setError(null);
    } catch (cause) {
      const code = codeOf(cause);
      if (isEnded(code)) ended(code);
      else if (mine === turn.current) setError(code);
    }
  };

  /** `then` has what is sure whatever else was asked for in the meantime. */
  async function run(
    work: Work,
    send: () => Promise<SharingData | null>,
    then: (answer: SharingData | null) => Partial<Asked>,
    isTold?: RefObject<boolean>,
  ): Promise<string | null> {
    const id = ++ids.current;
    const mine = ++turn.current;
    const begun = { id, work, isRunning: true, error: null, part_id: null };
    setAsked((all) => {
      const others = all.filter((one) => one.isRunning || subject(one.work) !== subject(work));
      const isAlone = !others.some(({ isRunning }) => isRunning);
      return [...(isAlone ? others.filter((one) => !isDone(one, sharing)) : others), begun];
    });
    const settle = (result: Partial<Asked>) => {
      setAsked((all) =>
        all.map((one) => (one.id === id ? { ...one, ...result, isRunning: false } : one)),
      );
    };
    try {
      const answer = await send();
      settle(then(answer));
      if (answer !== null && mine === turn.current) {
        setSharing(answer);
        setError(null);
        // Another one may have begun before this, and is not in this answer or is no more in it.
      } else void load();
      return null;
    } catch (cause) {
      const code = codeOf(cause);
      if (isTold?.current) setAsked((all) => all.filter((one) => one.id !== id));
      else settle({ error: code });
      if (isEnded(code)) ended(code);
      // It may have been done all the same.
      else void load();
      return code;
    }
  }

  const place: Place = {
    ...{ sharing, error, load, asked, clear },
    takeDown: (one, name) =>
      run(
        { kind: "take down", one, name },
        () => api.post<SharingData>(`/sharing/${one.id}/take-down`),
        () => {
          setSharing(
            (now) => now && { ...now, parts: now.parts.filter(({ id }) => id !== one.id) },
          );
          return {};
        },
      ),
    cancel: (password) =>
      run(
        { kind: "cancel", password, name: password.label },
        async () => {
          await api.post(`/sharing/passwords/${password.id}/cancel`);
          return null;
        },
        () => {
          const canceled_at = new Date().toISOString();
          setSharing(
            (now) =>
              now && {
                ...now,
                passwords: now.passwords.map((one) =>
                  one.id === password.id ? { ...one, canceled_at } : one,
                ),
              },
          );
          return {};
        },
      ),
    publish: (release, name, isTold) =>
      run(
        { kind: "publish", release, name },
        () => api.post<SharingData>("/sharing/publish", release),
        (answer) => {
          const own = answer?.parts.filter((one) => one.heading_id === release.heading_id) ?? [];
          const part = own.find((one) => one.piece_id === release.piece_id) ?? own[0];
          if (part === undefined) return {};
          setSharing(
            (now) =>
              now && { ...now, parts: [...now.parts.filter(({ id }) => id !== part.id), part] },
          );
          return { part_id: part.id };
        },
        isTold,
      ),
  };
  const failed = asked.filter((one) => !one.isRunning && !isDone(one, sharing));
  return (
    <Context value={place}>
      {children}
      {pathname !== LIST && (
        <Float error={failed.length === 0 ? null : failed.map(failedWords).join(" ")} news={null}>
          <div className="actions">
            <ButtonLink to={LIST}>Open Sharing</ButtonLink>
            <Button onClick={clear}>Close</Button>
          </div>
        </Float>
      )}
    </Context>
  );
}

/** Asks for the list whenever a screen opens that needs it. */
export function useSharing() {
  const place = useContext(Context);
  if (place === null) throw new Error("useSharing needs a SharingProvider");
  const { sharing, asked } = place;
  useOnce(place.load);
  const over = asked.filter(({ isRunning }) => !isRunning);
  return {
    ...place,
    running: asked.filter(({ isRunning }) => isRunning),
    done: over.filter((one) => isDone(one, sharing)),
    failed: over.filter((one) => !isDone(one, sharing)),
  };
}
