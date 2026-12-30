/** What is shared, and the guest passwords, as the server has them. */

import { useRef, useState } from "react";
import { api } from "../api";
import { codeOf, isEnded, useSession } from "../session";
import { useOnce } from "../useOnce";
import type { SharingData } from "./types";

export function useSharing() {
  const { ended } = useSession();
  const [sharing, setSharing] = useState<SharingData | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The last time it was asked for, or changed here. An older answer does not count. */
  const turn = useRef(0);
  const show = (now: SharingData) => {
    turn.current += 1;
    setSharing(now);
    setError(null);
  };
  const load = async () => {
    const mine = ++turn.current;
    try {
      const answer = await api.get<SharingData>("/sharing");
      if (mine === turn.current) show(answer);
    } catch (cause) {
      const code = codeOf(cause);
      if (isEnded(code)) ended(code);
      else if (mine === turn.current) setError(code);
    }
  };
  useOnce(load);
  return { sharing, error, load, show };
}
