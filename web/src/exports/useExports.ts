/** The PDFs there are, asked for again and again for as long as one is being made. */

import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { codeOf, useSession } from "../session";
import type { Pdf, PdfList } from "./types";

const AGAIN_MS = 2_000;

export const isUnfinished = ({ state }: Pdf) => state === "waiting" || state === "running";

export function useExports() {
  const { state: session, signedOut } = useSession();
  const [pdfs, setPdfs] = useState<readonly Pdf[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** How many answers in a row said that nothing makes them. One alone can come between two. */
  const [stalls, setStalls] = useState(0);
  const [said, setSaid] = useState("");
  const [isVisible, setVisible] = useState(() => document.visibilityState !== "hidden");
  const [answers, setAnswers] = useState(0);
  /** The last time it was asked, or changed here. An older answer does not count. */
  const turn = useRef(0);
  const latest = useRef<readonly Pdf[]>([]);

  const show = (now: readonly Pdf[]) => {
    latest.current = now;
    setPdfs(now);
  };
  const tell = (now: readonly Pdf[]) => {
    const waited = new Set(latest.current.filter(isUnfinished).map(({ id }) => id));
    const ended = now.filter((one) => waited.has(one.id) && !isUnfinished(one));
    if (ended.some(({ state }) => state === "failed"))
      setSaid("A PDF could not be made. Under Your PDFs it says why.");
    else if (ended.length > 0) setSaid("Your PDF is ready. It is under Your PDFs, below.");
  };
  const ask = async () => {
    const own = ++turn.current;
    try {
      const answer = await api.get<PdfList>("/exports");
      if (own !== turn.current) return;
      tell(answer.exports);
      show(answer.exports);
      setStalls((before) => (answer.stalled ? before + 1 : 0));
      setError(null);
    } catch (cause) {
      const code = codeOf(cause);
      if (code === "not_signed_in") signedOut(true);
      else if (own === turn.current) setError(code);
    } finally {
      setAnswers((before) => before + 1);
    }
  };
  const latestAsk = useRef(ask);
  useEffect(() => {
    latestAsk.current = ask;
  });

  useEffect(() => {
    const look = () => {
      setVisible(document.visibilityState !== "hidden");
    };
    document.addEventListener("visibilitychange", look);
    return () => {
      document.removeEventListener("visibilitychange", look);
    };
  }, []);
  // At first, and when the person is back, as others make PDFs too.
  const isHere = isVisible && session.status === "in" && session.expired === undefined;
  useEffect(() => {
    if (isHere) void latestAsk.current();
  }, [isHere]);
  // Only as long as one is being made: every answer renews the session, and an unused one ends.
  const isWaiting = isHere && pdfs?.some(isUnfinished) === true;
  useEffect(() => {
    if (!isWaiting) return;
    const timer = setTimeout(() => void latestAsk.current(), AGAIN_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [isWaiting, answers]);

  return {
    pdfs,
    error,
    said,
    isStalled: stalls > 1 && pdfs?.some(isUnfinished) === true,
    ask,
    add: (made: Pdf) => {
      turn.current += 1;
      setSaid("Your PDF is being made. It comes under Your PDFs, below.");
      show([made, ...latest.current.filter(({ id }) => id !== made.id)]);
      setAnswers((before) => before + 1);
    },
    remove: (gone: number) => {
      turn.current += 1;
      setSaid("");
      show(latest.current.filter(({ id }) => id !== gone));
      setAnswers((before) => before + 1);
    },
  };
}
