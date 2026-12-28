/** Who is signed in, as every screen sees it. */

import { createContext, useContext, useState, type ReactNode } from "react";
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
  | { status: "in"; me: Me; arrival?: Arrival; wantsNewCode?: boolean };

interface Session {
  state: State;
  /**
   * Asks the server. Its answer renews the session cookie, so never call this while signing in,
   * setting up, or using a recovery code: the answer could put an older cookie back.
   */
  load: () => Promise<void>;
  signedIn: (me: Me, arrival: Arrival) => void;
  signedOut: (expired: boolean) => void;
  update: (changes: Partial<Me>) => void;
  /** Opens the recovery code screen, which makes a new code. */
  startNewCode: () => void;
}

/** The code of anything that can go wrong, for messageFor. */
export function codeOf(error: unknown): string {
  if (error instanceof ApiError || error instanceof PasskeyError) return error.code;
  console.error(error);
  return "server_error";
}

const Context = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>({ status: "unknown" });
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
      setState({ status: "in", me, arrival });
    },
    signedOut(expired) {
      setState({ status: "out", expired });
    },
    update(changes) {
      setState((now) => {
        if (now.status !== "in") return now;
        const next: State = { status: "in", me: { ...now.me, ...changes } };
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
