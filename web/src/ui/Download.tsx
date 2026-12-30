import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { codeOf, isEnded, useSession } from "../session";
import { isHomeScreenApp, ShareFile } from "./ShareFile";

interface Props {
  /** Of the file, under /api. */
  path: string;
  children: string;
  /** What is said of a code. */
  message: (code: string) => string;
}

/** A file that is made as it is asked for. It is said here why there is none, if so. */
export function Download({ path, children, message }: Props) {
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
  // The link does the work by itself, and does not tell why it fails.
  const look = () => {
    looking.current?.abort();
    const { signal } = (looking.current = new AbortController());
    setWhy(null);
    api.find(path, signal).catch((cause: unknown) => {
      if (!signal.aborted) refused(cause);
    });
  };
  return (
    <>
      {isHomeScreenApp() ? (
        <ShareFile
          path={path}
          onStart={() => {
            setWhy(null);
          }}
          onFailed={refused}
        >
          {children}
        </ShareFile>
      ) : (
        // `download` keeps this page if the server has to refuse.
        <a className="button button-plain" href={`/api${path}`} download="" onClick={look}>
          {children}
        </a>
      )}
      {why !== null && <p role="alert">{`It was not downloaded. ${message(why)}`}</p>}
    </>
  );
}
