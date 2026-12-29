import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../api";
import { Button } from "./Button";

/**
 * Whether this is the book as an app on an iPhone or iPad. There a download opens a page of the
 * system's own, with no way back but to close the app (WebKit bug 290847).
 */
export function isHomeScreenApp(): boolean {
  return "standalone" in navigator && navigator.standalone === true && navigator.maxTouchPoints > 0;
}

interface Props {
  /** Of the file, under /api. */
  path: string;
  onStart: () => void;
  onFailed: (cause: unknown) => void;
  children: ReactNode;
}

/** In place of a download: the system's own sheet, which saves the file, sends it, or prints it. */
export function ShareFile({ path, onStart, onFailed, children }: Props) {
  const [isBusy, setIsBusy] = useState(false);
  /** Is here, but took longer than the system lets a press count for. It needs another. */
  const [ready, setReady] = useState<File | null>(null);
  const loading = useRef<AbortController>(undefined);
  useEffect(
    () => () => {
      loading.current?.abort();
    },
    [],
  );

  const share = async (file: File) => {
    try {
      await navigator.share({ files: [file] });
      setReady(null);
    } catch (error) {
      const name = error instanceof DOMException ? error.name : "";
      if (name === "NotAllowedError") setReady(file);
      else if (name === "AbortError")
        setReady(null); // the sheet was closed
      else throw error;
    }
  };
  const press = async () => {
    onStart();
    setIsBusy(true);
    const { signal } = (loading.current = new AbortController());
    try {
      const file = ready ?? (await api.file(path, signal));
      if (!signal.aborted) await share(file);
    } catch (error) {
      if (!signal.aborted) onFailed(error);
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <>
      <Button busy={isBusy} onClick={() => void press()}>
        {children}
      </Button>
      <span role="status">{ready !== null && "Ready. Press Download again."}</span>
    </>
  );
}
