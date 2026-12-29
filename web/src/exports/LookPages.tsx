import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api } from "../api";
import { messageFor } from "../messages";
import { codeOf, useSession } from "../session";
import { lookName } from "./words";

/**
 * Counts up when the person is back at this window, as the text may have been changed in another.
 * A browser would go on showing a picture it has for as long as the address is the same.
 */
export function useVisit(): number {
  const [visit, setVisit] = useState(() => Date.now());
  useEffect(() => {
    const look = () => {
      if (document.visibilityState === "visible") setVisit(Date.now());
    };
    document.addEventListener("visibilitychange", look);
    return () => {
      document.removeEventListener("visibilitychange", look);
    };
  }, []);
  return visit;
}

/** So long a page size stays chosen before its pages are asked for. */
const CALM_MS = 300;
/** While the server is busy, a page is asked for again so often, and after so long. */
const MOST_TRIES = 4;
const BUSY_MS = 3_000;

/**
 * Whose turn it is. The server makes one page at a time anyway, and what it was asked for it makes
 * to the end. So each is asked for when the one before has come or has failed, and of a size that
 * is no longer chosen there is never more than one on its way.
 */
export function usePages(looks: readonly string[], size: string, visit: number) {
  const [calm, setCalm] = useState(size);
  useEffect(() => {
    if (calm === size) return;
    const timer = setTimeout(() => {
      setCalm(size);
    }, CALM_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [calm, size]);
  const of = `${size} ${visit}`;
  const [answered, setAnswered] = useState<{ of: string; pages: ReadonlySet<string> }>({
    ...{ of, pages: new Set() },
  });
  // As it is when the answer comes: it may be one of an earlier visit, with that visit's `of`.
  const latest = useRef(of);
  useLayoutEffect(() => {
    latest.current = of;
  });
  const done = answered.of === of ? answered.pages : new Set<string>();
  // First of all the first pages, as these are what is compared.
  const order = [1, 2].flatMap((n) => looks.map((look) => `${look} ${n}`));
  const next = calm === size ? order.find((page) => !done.has(page)) : undefined;
  return {
    size,
    visit,
    mayAsk: (look: string, n: number) => done.has(`${look} ${n}`) || next === `${look} ${n}`,
    /** `at` is the visit for which it was asked for. */
    answer: (look: string, n: number, at: number) => {
      if (`${size} ${at}` !== latest.current) return;
      setAnswered((before) => {
        const pages = before.of === of ? before.pages : [];
        return { of, pages: new Set([...pages, `${look} ${n}`]) };
      });
    },
  };
}
type Pages = ReturnType<typeof usePages>;

/** The first two pages of the book in this look. */
export function LookPages({ look, pages }: { look: string; pages: Pages }) {
  return (
    <div className="look-pages" data-size={pages.size}>
      {([1, 2] as const).map((n) => (
        <LookPage key={`${pages.size} ${n}`} {...{ look, pages, n }} />
      ))}
    </div>
  );
}

function LookPage({ look, pages, n }: { look: string; pages: Pages; n: 1 | 2 }) {
  const { size, visit } = pages;
  const { signedOut } = useSession();
  /** The visit for which it was asked for. Until its turn, the picture there is stays. */
  const [asked, setAsked] = useState<number | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  /** Between a picture that failed and the next one. */
  const [isWaiting, setWaiting] = useState(false);
  const [round, setRound] = useState(0);
  if (asked !== visit && pages.mayAsk(look, n)) {
    setAsked(visit);
    setFailure(null);
    setWaiting(false);
  }
  const tries = useRef(0);
  const stop = useRef<AbortController>(undefined);
  // Before anything else can happen: an answer for the visit before must not fail this one.
  useLayoutEffect(() => {
    tries.current = 0;
    return () => {
      stop.current?.abort();
    };
  }, [asked]);
  const path = `/exports/pages/${look}/${size}/${n}`;
  const which = `The ${n === 1 ? "first" : "second"} page in ${lookName(look)}`;

  const again = () => {
    setFailure(null);
    setWaiting(false);
    setRound((before) => before + 1);
  };
  // A picture does not tell why it failed, so the server is asked once more.
  const findOut = async (at: number) => {
    stop.current?.abort();
    const { signal } = (stop.current = new AbortController());
    setWaiting(true);
    let code: string | null = null;
    try {
      await api.find(path, signal);
    } catch (cause) {
      code = codeOf(cause);
    }
    if (signal.aborted) return;
    if (code === "not_signed_in") signedOut(true);
    const isHopeful = code === null || code === "busy";
    if (isHopeful && tries.current < MOST_TRIES) {
      tries.current += 1;
      if (code === null) {
        again(); // it is there now
        return;
      }
      const timer = setTimeout(again, BUSY_MS);
      signal.addEventListener("abort", () => {
        clearTimeout(timer);
      });
    } else {
      setWaiting(false);
      setFailure(code ?? "server_error");
    }
    pages.answer(look, n, at);
  };

  return (
    <div className="look-page">
      {failure === null ? (
        <>
          <span aria-hidden="true">One moment</span>
          {asked !== null && !isWaiting && (
            <img
              src={`/api${path}?at=${asked}.${round}`}
              alt={which}
              onLoad={() => {
                pages.answer(look, n, asked);
              }}
              onError={() => void findOut(asked)}
            />
          )}
        </>
      ) : n === 2 && failure === "not_found" ? (
        <span className="look-none">There is no second page</span>
      ) : (
        <>
          <span role="status">{`This page cannot be shown. ${wordsFor(failure)}`}</span>
          <button
            type="button"
            className="link-button"
            onClick={() => {
              tries.current = 0;
              again();
            }}
          >
            Try again<span className="sr-only">{` ${which}`}</span>
          </button>
        </>
      )}
    </div>
  );
}

/** Those for a PDF would tell to make it with fewer chapters. */
function wordsFor(code: string): string {
  if (code === "needs_sources")
    return "A footnote in it names a source, which cannot be printed yet.";
  if (code === "typesetting_failed") return "There may be something unusual in the first chapter.";
  return messageFor(code);
}
