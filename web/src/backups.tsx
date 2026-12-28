/** How the backups are, asked for the admin on every screen. */

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router";
import { api } from "./api";
import { codeOf, useMe, useSession } from "./session";

export interface BackupStatus {
  state: "ok" | "failed" | "late" | "never";
  last_success: string | null;
  message: string | null;
  needs_attention: boolean;
}

interface Backups {
  /** Null until the server has answered. */
  status: BackupStatus | null;
  /** The code of what went wrong with the last time it was asked, if anything did. */
  error: string | null;
  busy: boolean;
  check: () => Promise<void>;
}

// The answer changes once a day. Asking only when the person does something, and not by the
// clock, matters: every answer renews the session, and an unused one has to end.
const FRESH_MS = 5 * 60 * 1000;

const Context = createContext<Backups | null>(null);

export function BackupsProvider({ children }: { children: ReactNode }) {
  const { role } = useMe();
  const { signedOut } = useSession();
  const { pathname } = useLocation();
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const asking = useRef(false);
  const answeredAt = useRef(-Infinity);
  const admin = role === "admin";

  const check = async () => {
    if (asking.current) return;
    asking.current = true;
    setBusy(true);
    try {
      setStatus(await api.get<BackupStatus>("/backups/status"));
      setError(null);
      answeredAt.current = Date.now();
    } catch (cause) {
      const code = codeOf(cause);
      if (code === "not_signed_in") signedOut(true);
      else setError(code);
    } finally {
      asking.current = false;
      setBusy(false);
    }
  };

  const checkIfOld = useRef(() => undefined as unknown);
  useEffect(() => {
    checkIfOld.current = () => {
      if (admin && Math.abs(Date.now() - answeredAt.current) > FRESH_MS) void check();
    };
  });
  useEffect(() => {
    checkIfOld.current();
  }, [pathname]);
  useEffect(() => {
    const seen = () => {
      if (document.visibilityState === "visible") checkIfOld.current();
    };
    document.addEventListener("visibilitychange", seen);
    return () => {
      document.removeEventListener("visibilitychange", seen);
    };
  }, []);

  return <Context value={admin ? { status, error, busy, check } : null}>{children}</Context>;
}

/** Null for everyone but the admin, and on the screens before signing in. */
export function useBackups(): Backups | null {
  return useContext(Context);
}
