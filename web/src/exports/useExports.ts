/** The files there are, asked for again and again for as long as one is being made. */

import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { codeOf, useMe, useSession } from "../session";
import type { Pdf, PdfList } from "./types";
import { kindName } from "./words";

const AGAIN_MS = 2_000;
/** While nothing makes them, which only someone at the server can change. */
const STALLED_MS = 15_000;

export const isUnfinished = ({ state }: Pdf) => state === "waiting" || state === "running";

const nothing = { words: "", of: null };
/** The words for the file of everything stand under the list, and those for the others above it. */
const placeOf = (layout: Pdf["layout"] | null) => (layout === "everything" ? "above" : "below");

export function useExports() {
  const { state: session, signedOut } = useSession();
  const { display_name } = useMe();
  const [pdfs, setPdfs] = useState<readonly Pdf[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** How many answers in a row said that nothing makes them. One alone can come between two. */
  const [stalls, setStalls] = useState(0);
  const [said, setSaid] = useState<{ words: string; of: Pdf["layout"] | null }>(nothing);
  const [isVisible, setVisible] = useState(() => document.visibilityState !== "hidden");
  const [answers, setAnswers] = useState(0);
  /** The last time it was asked, or changed here. An older answer does not count. */
  const turn = useRef(0);
  const latest = useRef<readonly Pdf[]>([]);
  /** Those asked for on this page. Of the others only the name of the person is known. */
  const own = useRef(new Set<number>());
  /** What was asked for last on this page. */
  const last = useRef<Pdf["layout"] | null>(null);

  const show = (now: readonly Pdf[]) => {
    latest.current = now;
    setPdfs(now);
  };
  const tell = (now: readonly Pdf[]) => {
    const waited = new Set(latest.current.filter(isUnfinished).map(({ id }) => id));
    const isMine = ({ id, by }: Pdf) => own.current.has(id) || by === display_name;
    const ended = now.filter((one) => waited.has(one.id) && !isUnfinished(one) && isMine(one));
    const failed = ended.find(({ state }) => state === "failed");
    const [first] = ended;
    const isMixed = ended.some(({ layout }) => layout !== first?.layout);
    const of = isMixed ? last.current : (first?.layout ?? null);
    if (failed !== undefined)
      setSaid({
        words: `A ${kindName(failed.layout)} could not be made. Under Your files it says why.`,
        of,
      });
    else if (first !== undefined && !isMixed)
      setSaid({
        words: `Your ${kindName(first.layout)} is ready. It is under Your files, ${placeOf(of)}.`,
        of,
      });
    else if (first !== undefined)
      setSaid({ words: `Your files are ready. They are under Your files, ${placeOf(of)}.`, of });
  };
  const ask = async () => {
    const mine = ++turn.current;
    try {
      const answer = await api.get<PdfList>("/exports");
      if (mine !== turn.current) return;
      tell(answer.exports);
      show(answer.exports);
      setStalls((before) => (answer.stalled ? before + 1 : 0));
      setError(null);
    } catch (cause) {
      const code = codeOf(cause);
      if (code === "not_signed_in") signedOut(true);
      else if (mine === turn.current) setError(code);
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
  // At first, and when the person is back, as others make some too.
  const isHere = isVisible && session.status === "in" && session.expired === undefined;
  useEffect(() => {
    if (isHere) void latestAsk.current();
  }, [isHere]);
  // Only as long as one is being made: every answer renews the session, and an unused one ends.
  const isWaiting = isHere && pdfs?.some(isUnfinished) === true;
  const isStalled = stalls > 1 && pdfs?.some(isUnfinished) === true;
  useEffect(() => {
    if (!isWaiting) return;
    const wait = isStalled ? STALLED_MS : AGAIN_MS;
    const timer = setTimeout(() => void latestAsk.current(), wait);
    return () => {
      clearTimeout(timer);
    };
  }, [isWaiting, isStalled, answers]);

  return {
    pdfs,
    error,
    said: said.of === "everything" ? "" : said.words,
    saidOfEverything: said.of === "everything" ? said.words : "",
    isStalled,
    ask,
    add: (made: Pdf) => {
      turn.current += 1;
      own.current.add(made.id);
      last.current = made.layout;
      setSaid({
        words: `Your ${kindName(made.layout)} is being made. It comes under Your files, ${placeOf(made.layout)}.`,
        of: made.layout,
      });
      show([made, ...latest.current.filter(({ id }) => id !== made.id)]);
      setAnswers((before) => before + 1);
    },
    remove: (gone: number) => {
      turn.current += 1;
      setSaid(nothing);
      show(latest.current.filter(({ id }) => id !== gone));
      setAnswers((before) => before + 1);
    },
  };
}
