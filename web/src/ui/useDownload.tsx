import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../api";
import { codeOf, isEnded, useSession } from "../session";
import { isHomeScreenApp, ShareFile } from "./ShareFile";

/**
 * The link to a file under /api, and why it was not downloaded, which the browser does not tell.
 * The link does the work by itself, and `look` finds out at the same time whether the file is there.
 */
export function useDownload(path: string) {
  const { ended } = useSession();
  const [why, setWhy] = useState<string | null>(null);
  const looking = useRef<AbortController>(undefined);
  useEffect(
    () => () => {
      looking.current?.abort();
    },
    [],
  );
  const refused = (cause: unknown) => {
    const code = codeOf(cause);
    if (isEnded(code)) ended(code);
    else setWhy(code);
  };
  const look = () => {
    looking.current?.abort();
    const { signal } = (looking.current = new AbortController());
    api.find(path, signal).then(
      () => {
        if (!signal.aborted) setWhy(null);
      },
      (cause: unknown) => {
        if (!signal.aborted) refused(cause);
      },
    );
  };
  const forget = () => {
    setWhy(null);
  };
  const link = (children: ReactNode, onPress: () => void) =>
    isHomeScreenApp() ? (
      <ShareFile path={path} onStart={forget} onFailed={refused}>
        {children}
      </ShareFile>
    ) : (
      // `download` keeps this page if the server has to refuse.
      <a className="button button-plain" href={`/api${path}`} download="" onClick={onPress}>
        {children}
      </a>
    );
  return { why, look, forget, link };
}
