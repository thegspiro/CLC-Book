import { useEffect, useState } from "react";
import { api, ApiError } from "../api";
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

/** The first two pages of the book in this look. */
export function LookPages(props: { look: string; size: string; visit: number }) {
  const { look, size } = props;
  return (
    <div className="look-pages" data-size={size}>
      {([1, 2] as const).map((n) => (
        <LookPage key={`${size} ${n}`} n={n} name={lookName(look)} {...props} />
      ))}
    </div>
  );
}

interface Failed {
  visit: number;
  /** Null until it is known why. */
  code: string | null;
}

function LookPage(props: { look: string; size: string; visit: number; n: 1 | 2; name: string }) {
  const { look, size, visit, n, name } = props;
  const { signedOut } = useSession();
  const [failure, setFailure] = useState<Failed | null>(null);
  const [tries, setTries] = useState(0);
  const failed = failure?.visit === visit ? failure : null;
  const path = `/exports/pages/${look}/${size}/${n}`;
  const which = `The ${n === 1 ? "first" : "second"} page in ${name}`;

  // A picture does not tell why it failed, so the server is asked once more.
  const findOut = async () => {
    setFailure({ visit, code: null });
    try {
      await api.get(path);
    } catch (cause) {
      const code = codeOf(cause);
      if (code === "not_signed_in") signedOut(true);
      // It is there now, and only is no JSON.
      const isThere = cause instanceof ApiError && cause.status === 200;
      if (isThere && tries === 0) again();
      else setFailure({ visit, code });
    }
  };
  const again = () => {
    setFailure(null);
    setTries((before) => before + 1);
  };

  return (
    <div className="look-page">
      {failed === null ? (
        <>
          <span aria-hidden="true">One moment</span>
          <img
            src={`/api${path}?at=${visit}.${tries}`}
            alt={which}
            onError={() => void findOut()}
          />
        </>
      ) : failed.code === null ? (
        <span>One moment</span>
      ) : n === 2 && failed.code === "not_found" ? (
        <span className="look-none">There is no second page</span>
      ) : (
        <>
          <span role="status">{`This page cannot be shown. ${wordsFor(failed.code)}`}</span>
          <button type="button" className="link-button" onClick={again}>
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
