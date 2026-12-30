/** The texts and recordings of all sources, and those that are on their way to the server. */

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { codeOf, isEnded, useMe, useSession } from "../session";
import { uploadsFor } from "../uploads/queue";
import { useOnce } from "../useOnce";
import { newId } from "../writing/ids";
import { attachedServer, type AttachedServer } from "./server";
import type { FileKind, SourceFile } from "./types";
import { isAtWork } from "./words";

/** A file that is being sent. */
export interface Sent {
  key: string;
  source_id: number;
  kind: FileKind;
  name: string;
  bytes: number;
  received: number;
  /** Why it stopped. */
  error: string | null;
  /** Why it waits, as while there is no connection. It then goes on by itself. */
  held: string | null;
}

interface Sending extends Sent {
  file: File;
  recording_id: number | null;
  /** Once all of it is there. */
  upload_id: number | null;
  stop: AbortController;
}

interface Shared {
  /** All of them, for an admin also those that were removed. Null until they are read. */
  files: SourceFile[] | null;
  error: string | null;
  reload: () => Promise<void>;
  server: AttachedServer;
  // Each of these throws an ApiError if it is not done.
  change: (id: number, to: { first_page: number; recording_id: number | null }) => Promise<void>;
  remove: (id: number) => Promise<void>;
  putBack: (id: number) => Promise<void>;
  readAgain: (id: number) => Promise<void>;
  sent: readonly Sent[];
  /** It goes on while another part of the app is looked at. */
  send: (kind: FileKind, source: number, file: File, recording?: number | null) => void;
  sendAgain: (key: string) => void;
  /** Also takes one that stopped out of the list. */
  stopSending: (key: string) => void;
}

const Context = createContext<Shared | null>(null);

const purposes: Record<FileKind, { name: string; most: number }> = {
  // As in server/clcbook/attached/purposes.py.
  text: { name: "source_text", most: 200_000_000 },
  recording: { name: "recording", most: 2_000_000_000 },
  transcript: { name: "transcript", most: 5_000_000 },
};

/** So often it is looked how far the reading is. */
const LOOK_MS = 3_000;

export function AttachedProvider({ children }: { children: ReactNode }) {
  const { user_key } = useMe();
  const { state: session, ended, hold } = useSession();
  const [server] = useState(() => attachedServer(user_key));
  const queue = uploadsFor(user_key);
  const [files, setFiles] = useState<SourceFile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<readonly Sent[]>([]);
  const sending = useRef<Sending[]>([]);
  const reading = useRef<Promise<void> | null>(null);
  // How many changes were sent or answered. An answer to reading from before one is too old.
  const changes = useRef(0);

  const read = async () => {
    try {
      let asked: number;
      let answer: Awaited<ReturnType<typeof server.read>>;
      do {
        asked = changes.current;
        answer = await server.read();
      } while (asked !== changes.current);
      setFiles(answer.files);
      setError(null);
    } catch (cause) {
      const code = codeOf(cause);
      if (isEnded(code)) ended(code);
      else setError(code);
    } finally {
      reading.current = null;
    }
  };
  const reload = () => (reading.current ??= read());
  const change = async (work: Promise<SourceFile>) => {
    changes.current += 1;
    try {
      const one = await work;
      setFiles((all) => all && [...all.filter(({ id }) => id !== one.id), one]);
    } finally {
      changes.current += 1;
    }
  };

  const show = () => {
    setSent(
      sending.current.map(({ key, source_id, kind, name, bytes, received, error, held }) => ({
        ...{ key, source_id, kind, name, bytes, received, error, held },
      })),
    );
  };
  const drop = (one: Sending) => {
    sending.current = sending.current.filter((other) => other !== one);
    show();
  };
  const run = async (one: Sending) => {
    one.error = one.held = null;
    one.stop = new AbortController();
    const { signal } = one.stop;
    show();
    try {
      one.upload_id ??= await queue.sendFile(
        purposes[one.kind].name,
        one.file,
        ({ percent, is, error }) => {
          one.received = (one.bytes * percent) / 100;
          one.held = is === "held" ? error : null;
          if (signal.aborted) return;
          show();
          if (one.held !== null && isEnded(one.held)) ended(one.held);
        },
        signal,
      );
      if (signal.aborted) return;
      const { key, source_id, kind, upload_id, recording_id } = one;
      await change(server.attach({ key, source_id, kind, upload_id, recording_id }));
      drop(one);
      await reload(); // a transcript that was there may belong to it now
    } catch (cause) {
      if (signal.aborted) return;
      const code = codeOf(cause);
      // The server gives up what nothing was made of for days. Then it has to be sent again.
      if (code === "not_found") one.upload_id = null;
      one.error = code;
      show();
      if (isEnded(code)) ended(code);
    }
  };
  const latest = useRef(run);
  useEffect(() => {
    latest.current = run;
  });
  // What stopped because the session had ended goes on when the person is back.
  const isIn = session.status === "in" && session.expired === undefined;
  useEffect(() => {
    if (!isIn) return;
    queue.goOn();
    for (const one of sending.current)
      if (one.error !== null && isEnded(one.error)) void latest.current(one);
  }, [isIn, queue]);

  // The files are only in this window.
  useEffect(() => hold(() => sending.current.length > 0, { asksItself: true }), [hold]);
  useEffect(() => {
    const ask = (event: BeforeUnloadEvent) => {
      if (sending.current.some(({ error }) => error === null)) event.preventDefault();
    };
    window.addEventListener("beforeunload", ask);
    return () => {
      window.removeEventListener("beforeunload", ask);
      // Someone else's page has nothing to do with them.
      for (const { stop } of sending.current) stop.abort();
    };
  }, []);

  const shared: Shared = {
    ...{ files, error, reload, server, sent },
    change: (id, to) => change(server.change(id, to)),
    remove: (id) => change(server.remove(id)),
    putBack: (id) => change(server.putBack(id)),
    readAgain: (id) => change(server.readAgain(id)),
    send: (kind, source_id, file, recording_id = null) => {
      const { name, size: bytes } = file;
      const one: Sending = {
        ...{ key: newId(), source_id, kind, name, bytes, received: 0 },
        ...{
          error: null,
          held: null,
          file,
          recording_id,
          upload_id: null,
          stop: new AbortController(),
        },
      };
      sending.current = [...sending.current, one];
      if (bytes > purposes[kind].most) one.error = "too_big";
      else if (bytes === 0) one.error = "empty_file";
      if (one.error === null) void run(one);
      else show();
    },
    sendAgain: (key) => {
      const one = sending.current.find((one) => one.key === key);
      if (one !== undefined && one.error !== null) void run(one);
    },
    stopSending: (key) => {
      const one = sending.current.find((one) => one.key === key);
      if (one === undefined) return;
      one.stop.abort();
      drop(one);
    },
  };
  return <Context value={shared}>{children}</Context>;
}

/**
 * The files, asked for anew whenever a screen that uses them opens. Null for those who are not
 * told of them.
 */
export function useAttached(isWanted = true): Shared | null {
  const shared = useContext(Context);
  useOnce(() => shared?.reload(), isWanted && shared !== null);
  return shared;
}

/** Looks now and then how far the reading of these is, for as long as they are shown. */
export function useProgress(files: readonly SourceFile[]): void {
  const shared = useContext(Context);
  const works = files.some(isAtWork);
  const reload = useRef(shared?.reload);
  useEffect(() => {
    reload.current = shared?.reload;
  });
  useEffect(() => {
    if (!works) return;
    const timer = setInterval(() => {
      if (!document.hidden) void reload.current?.();
    }, LOOK_MS);
    return () => {
      clearInterval(timer);
    };
  }, [works]);
}

/** Those of one source that are not removed. */
export const filesOf = (files: readonly SourceFile[] | null | undefined, source: number) =>
  (files ?? []).filter(({ source_id, removed }) => source_id === source && !removed);

/** A recording with its transcript, whichever of the two is asked for. */
export function pairOf(files: readonly SourceFile[], file: SourceFile) {
  if (file.kind === "text") return { recording: null, transcript: null };
  if (file.kind === "recording") {
    const its = files.filter(({ recording_id, removed }) => recording_id === file.id && !removed);
    return { recording: file, transcript: its[0] ?? null };
  }
  const recording = files.find(({ id, removed }) => id === file.recording_id && !removed);
  return { recording: recording ?? null, transcript: file };
}
