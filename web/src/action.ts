import { useRef, useState } from "react";
import { codeOf, useSession } from "./session";

/** Something a button starts: one at a time, with the code of what went wrong, if anything. */
export function useAction() {
  const { signedOut } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);

  async function run(work: () => Promise<void>): Promise<void> {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (cause) {
      const code = codeOf(cause);
      if (code === "not_signed_in") signedOut(true);
      else setError(code);
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  const clear = () => {
    setError(null);
  };
  return { busy, error, run, clear };
}
