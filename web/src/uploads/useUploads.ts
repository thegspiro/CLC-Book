import { useEffect, useRef, useSyncExternalStore } from "react";
import { isEnded, useMe, useSession } from "../session";
import { uploadsFor } from "./queue";

/**
 * The large files of whoever is signed in. While any is on its way, the page is kept, because only
 * it has the files. If the session ends the person is asked to sign in, and then it goes on.
 */
export function useUploads() {
  const { user_key } = useMe();
  const { state, ended, hold } = useSession();
  const queue = uploadsFor(user_key);
  const files = useSyncExternalStore(queue.subscribe, queue.now);
  const latest = useRef(ended);
  useEffect(() => {
    latest.current = ended;
  });

  const isIn = state.status === "in" && state.expired === undefined;
  useEffect(() => {
    if (isIn) queue.goOn();
  }, [isIn, queue]);

  const isSending = files.some(({ is }) => is === "waits" || is === "sending" || is === "held");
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
  const problem = files.find(({ is }) => is === "held")?.error ?? null;
  useEffect(() => {
    if (problem !== null && isEnded(problem)) latest.current(problem);
  }, [problem]);

  return { files, queue };
}
