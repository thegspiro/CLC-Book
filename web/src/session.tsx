/** Who is signed in, as every screen sees it. */

import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import { api, ApiError } from "./api";
import { PasskeyError } from "./passkeys";

export interface Me {
  user_key: string;
  display_name: string;
  role: "admin" | "contributor" | "reviewer";
  passkey_count: number;
  needs_recovery_code: boolean;
}

/** How the person came in, for advice that depends on it. Forgotten when the page reloads. */
type Arrival = "setup" | "recovery" | "passkey";

type State =
  | { status: "unknown" }
  | { status: "problem"; code: string }
  | { status: "out"; expired: boolean }
  | {
      status: "in";
      me: Me;
      arrival?: Arrival;
      wantsNewCode?: boolean;
      /** The session has ended under a page that stays. The person is asked to sign in, or has put that off. */
      expired?: "ask" | "later";
      /**
       * Someone else has signed in, and sees nothing of `me` from then on. `isAtRisk` once it is
       * known that words of `me` are in this window and nowhere else.
       */
      visitor?: { me: Me; isAtRisk: boolean };
    };

interface Session {
  state: State;
  /**
   * Asks the server. Its answer renews the session cookie, so never call this while signing in,
   * setting up, or using a recovery code: the answer could put an older cookie back.
   */
  load: () => Promise<void>;
  signedIn: (me: Me, arrival: Arrival) => void;
  /** With `expired`, a page that is held stays, with the sign-in over it. */
  signedOut: (expired: boolean) => void;
  /** After a refusal that says so: the session has ended, or is someone else's now. */
  ended: (code: string) => void;
  /** What then becomes of an open page if it is someone else's. Returns the way to call it off. */
  whenOther: (arrive: () => void) => () => void;
  /**
   * Keeps the page when the session ends, until it is let go of, or if this is so just then.
   * `asksItself` is for what "Sign out" asks about in words of its own, and not as isAtRisk.
   * `byHand` is for what is saved with a button, and not by itself when the person is back.
   */
  hold: (onlyIf?: () => boolean, how?: { asksItself?: true; byHand?: true }) => () => void;
  /** Whether something is held that is not sent by itself when the person is back. */
  needsSave: () => boolean;
  /** Whether something that only this window has would be lost with the page. */
  isAtRisk: () => boolean;
  /** Whether anything is held that would be lost with the page, whoever asks about it. */
  holdsUnsaved: () => boolean;
  /** Hides the page from someone else who has signed in. Returns whether it is still about them. */
  visited: (by: Me, isAtRisk: boolean) => () => boolean;
  /** Asks a person whose session has ended to sign in again, or leaves them alone for now. */
  askToSignIn: (ask: boolean) => void;
  update: (changes: Partial<Me>) => void;
  /** Opens the recovery code screen, which makes a new code. */
  startNewCode: () => void;
}

/** Whether it says that nobody is signed in here any more, or someone else. */
export const isEnded = (code: string) => code === "not_signed_in" || code === "other_person";

/** The code of anything that can go wrong, for messageFor. */
export function codeOf(error: unknown): string {
  if (error instanceof ApiError || error instanceof PasskeyError) return error.code;
  console.error(error);
  return "server_error";
}

const Context = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ status: "unknown" });
  const holds = useRef(
    new Set<{ onlyIf: (() => boolean) | undefined; asksItself?: true; byHand?: true }>(),
  );
  const hold = useCallback((onlyIf?: () => boolean, how?: { asksItself?: true; byHand?: true }) => {
    const one = { onlyIf, ...how };
    holds.current.add(one);
    return () => {
      holds.current.delete(one);
    };
  }, []);
  const visit = useRef<Me | null>(null);
  const other = useRef<(() => void) | null>(null);
  const whenOther = useCallback((arrive: () => void) => {
    other.current = arrive;
    return () => {
      if (other.current === arrive) other.current = null;
    };
  }, []);
  const session: Session = {
    state,
    async load() {
      try {
        setState({ status: "in", me: await api.get<Me>("/me") });
      } catch (error) {
        const code = codeOf(error);
        if (code === "not_signed_in") setState({ status: "out", expired: false });
        else setState({ status: "problem", code });
      }
    },
    signedIn(me, arrival) {
      visit.current = null;
      setState((now) => {
        if (now.status !== "in" || now.expired === undefined || now.me.user_key !== me.user_key)
          return { status: "in", me, arrival };
        // The page stays. A new recovery code is asked for the next time the book is opened.
        const next: State = { ...now, me: { ...me, needs_recovery_code: false } };
        delete next.expired;
        delete next.visitor;
        return next;
      });
    },
    visited(by, isAtRisk) {
      visit.current = by;
      setState((now) =>
        now.status === "in" ? { ...now, expired: "later", visitor: { me: by, isAtRisk } } : now,
      );
      return () => visit.current === by;
    },
    signedOut(expired) {
      const isHeld = expired && [...holds.current].some(({ onlyIf }) => onlyIf?.() ?? true);
      if (!isHeld) visit.current = null;
      setState((now) => {
        if (!isHeld || now.status !== "in") return { status: "out", expired };
        return now.expired === undefined ? { ...now, expired: "ask" } : now;
      });
    },
    ended(code) {
      if (code !== "other_person") session.signedOut(true);
      // With no page that has anything to keep, it simply becomes theirs.
      else if (other.current === null) void session.load();
      else other.current();
    },
    whenOther,
    hold,
    isAtRisk: () =>
      [...holds.current].some(({ onlyIf, asksItself }) => !asksItself && (onlyIf?.() ?? false)),
    needsSave: () =>
      [...holds.current].some(({ onlyIf, byHand }) => byHand && (onlyIf?.() ?? true)),
    holdsUnsaved: () => [...holds.current].some(({ onlyIf }) => onlyIf?.() ?? false),
    askToSignIn(ask) {
      setState((now) =>
        now.status === "in" && now.expired !== undefined
          ? { ...now, expired: ask ? "ask" : "later" }
          : now,
      );
    },
    update(changes) {
      setState((now) => {
        if (now.status !== "in") return now;
        const next: State = { status: "in", me: { ...now.me, ...changes } };
        if (now.expired !== undefined) next.expired = now.expired;
        if (now.visitor !== undefined) next.visitor = now.visitor;
        // Whoever has seen their passkeys needs no more advice to look at them.
        if (now.arrival !== undefined && changes.passkey_count === undefined)
          next.arrival = now.arrival;
        return next;
      });
    },
    startNewCode() {
      setState((now) => (now.status === "in" ? { ...now, wantsNewCode: true } : now));
    },
  };
  return <Context value={session}>{children}</Context>;
}

export function useSession(): Session {
  const session = useContext(Context);
  if (session === null) throw new Error("useSession needs a SessionProvider");
  return session;
}

/** For screens that are only shown to someone who is signed in. */
export function useMe(): Me {
  const { state } = useSession();
  if (state.status !== "in") throw new Error("nobody is signed in");
  return state.me;
}
