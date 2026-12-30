/** The texts and recordings of all sources, and those that are on their way to the server. */

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError } from "../api";
import { codeOf, isEnded, useMe, useSession } from "../session";
import { uploadsFor, type Queue } from "../uploads/queue";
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
  /** All of it is there, and it only has to become part of the source. */
  isWhole: boolean;
}

interface Sending extends Omit<Sent, "isWhole"> {
  file: File;
  recording_id: number | null;
  /** Its name in the queue, once it is there. */
  queued: number | null;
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
  /** Whether any is on its way, or can still be sent with another try. */
  isSending: () => boolean;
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
/** With each try of the last step that fails, it waits longer. */
const WAITS_MS = [1_000, 2_000, 4_000, 8_000, 15_000];

/** Whether the same file can only fail again. */
const FINAL = new Set([
  ...["too_big", "empty_file", "not_transcript", "wrong_kind", "source_removed"],
  ...["has_transcript", "file_changed", "too_long", "recording_removed"],
]);
export const isFinal = (code: string) => FINAL.has(code);

/** What passes by itself. A fault of the server may be there for this file only. */
const passes = (cause: unknown, tries: number) =>
  cause instanceof ApiError &&
  (cause.status === 0 ||
    cause.status === 429 ||
    cause.status > 500 ||
    (cause.status === 500 && tries < WAITS_MS.length)) &&
  cause.code !== "no_room";

/** So long, or until the connection is back. */
const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    const wake = () => {
      clearTimeout(timer);
      window.removeEventListener("online", wake);
      resolve();
    };
    const timer = setTimeout(wake, ms);
    window.addEventListener("online", wake);
  });

function callOff(one: Sending, queue: Queue) {
  one.stop.abort();
  if (one.queued !== null) queue.callOff(one.queued);
}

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
      sending.current.map(
        ({ key, source_id, kind, name, bytes, received, error, held, upload_id }) => ({
          ...{ key, source_id, kind, name, bytes, received, error, held },
          isWhole: upload_id !== null,
        }),
      ),
    );
  };
  const drop = (one: Sending) => {
    sending.current = sending.current.filter((other) => other !== one);
    show();
  };
  /** The last step, once all of the file is there: it becomes part of the source. */
  const attach = async (one: Sending) => {
    const { signal } = one.stop;
    const isOff = () => signal.aborted;
    for (let tries = 0; one.upload_id !== null; tries += 1)
      try {
        const { key, source_id, kind, upload_id, recording_id } = one;
        // The key is the same each time, so one whose answer was lost is not there twice.
        await change(server.attach({ key, source_id, kind, upload_id, recording_id }));
        drop(one);
        await reload(); // a transcript that was there may belong to it now
        return;
      } catch (cause) {
        if (isOff()) return;
        const code = codeOf(cause);
        if (passes(cause, tries)) {
          one.held = code;
          show();
          await pause(WAITS_MS[Math.min(tries, WAITS_MS.length - 1)] ?? 0);
          if (isOff()) return;
          one.held = null;
          show();
          continue;
        }
        // The server gives up what nothing was made of for days. Then it is sent again.
        if (code === "not_found") one.upload_id = one.queued = null;
        one.error = code;
        show();
        if (isEnded(code)) ended(code);
        return;
      }
  };
  /** From where it stopped. */
  const run = (one: Sending) => {
    one.error = one.held = null;
    if (one.upload_id !== null) void attach(one);
    else if (one.queued !== null) queue.tryAgain(one.queued);
    else [one.queued = null] = queue.add(purposes[one.kind].name, [one.file]);
    show();
  };
  /** What the queue says of those that it sends. */
  const hear = () => {
    const its = new Map(queue.now().map((now) => [now.key, now]));
    for (const one of sending.current) {
      const now = one.queued === null ? undefined : its.get(one.queued);
      if (now === undefined || one.upload_id !== null) continue;
      one.received = (one.bytes * now.percent) / 100;
      const wasHeld = one.held;
      one.held = now.is === "held" ? now.error : null;
      if (now.is === "wrong") one.error = now.error ?? "server_error";
      if (now.is === "done" && now.id !== null) {
        one.upload_id = now.id;
        queue.callOff(now.key); // off its list, as it is done
        void attach(one);
      }
      if (one.held !== null && one.held !== wasHeld && isEnded(one.held)) ended(one.held);
    }
    show();
  };
  const latest = useRef({ run, hear });
  useEffect(() => {
    latest.current = { run, hear };
  });
  useEffect(
    () =>
      queue.subscribe(() => {
        latest.current.hear();
      }),
    [queue],
  );
  // What stopped because the session had ended goes on when the person is back.
  const isIn = session.status === "in" && session.expired === undefined;
  useEffect(() => {
    if (!isIn) return;
    queue.goOn();
    for (const one of sending.current)
      if (one.error !== null && isEnded(one.error)) latest.current.run(one);
  }, [isIn, queue]);

  // The files are only in this window. "Sign out" asks about them: Layout.
  const [isSending] = useState(
    () => () => sending.current.some(({ error }) => error === null || !isFinal(error)),
  );
  useEffect(() => hold(isSending, { asksItself: true }), [hold, isSending]);
  useEffect(() => {
    const ask = (event: BeforeUnloadEvent) => {
      if (isSending()) event.preventDefault();
    };
    window.addEventListener("beforeunload", ask);
    return () => {
      window.removeEventListener("beforeunload", ask);
      // Someone else's page has nothing to do with them.
      for (const one of sending.current) callOff(one, queue);
      sending.current = [];
    };
  }, [isSending, queue]);

  const shared: Shared = {
    ...{ files, error, reload, server, sent, isSending },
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
          queued: null,
          upload_id: null,
          stop: new AbortController(),
        },
      };
      sending.current = [...sending.current, one];
      if (bytes > purposes[kind].most) one.error = "too_big";
      else if (bytes === 0) one.error = "empty_file";
      if (one.error === null) run(one);
      else show();
    },
    sendAgain: (key) => {
      const one = sending.current.find((one) => one.key === key);
      if (one !== undefined && one.error !== null) run(one);
    },
    stopSending: (key) => {
      const one = sending.current.find((one) => one.key === key);
      if (one === undefined) return;
      callOff(one, queue);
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

const never = () => false;

/** Whether files are on their way that signing out would throw away. */
export const useSendingFiles = (): (() => boolean) => useContext(Context)?.isSending ?? never;
