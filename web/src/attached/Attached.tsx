/** The texts and recordings of a source, on its page. */

import { useId, useState } from "react";
import { Link } from "react-router";
import { useAction } from "../action";
import { sizeOf } from "../exports/words";
import { attachedMessage } from "../messages";
import { isEnded } from "../session";
import type { Source } from "../sources/types";
import { ChooseFile } from "../transfer/Send";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Notice } from "../ui/Notice";
import { count, counted } from "../writing/words";
import { filesOf, isFinal, useAttached, useProgress, type Sent } from "./AttachedProvider";
import type { FileKind, SourceFile } from "./types";
import { kindWords, sizeWords } from "./words";

/** Old and wrong ones can be chosen too, so that it is said why they cannot be read. */
const accepts: Record<FileKind, string> = {
  text: ".pdf,.docx,.doc,.txt,application/pdf,text/plain",
  recording: "audio/*,.mp3,.m4a,.wav,.flac,.ogg,.mp4",
  // A phone does not know these by their names, and would let nobody choose one.
  transcript: "",
};
export const adds: Record<FileKind, string> = {
  text: "Add a text",
  recording: "Add a recording",
  transcript: "Add a transcript",
};

export function AddFile(props: { kind: FileKind; source: number; recording?: number }) {
  const { kind, source, recording } = props;
  const shared = useAttached();
  if (shared === null) return null;
  return (
    <ChooseFile
      kind="plain"
      accept={accepts[kind]}
      onFile={(file) => {
        shared.send(kind, source, file, recording);
      }}
    >
      {adds[kind]}
    </ChooseFile>
  );
}

export function Attached({ source: { id, removed } }: { source: Source }) {
  const shared = useAttached();
  const title = useId();
  const files = filesOf(shared?.files, id);
  useProgress(files);
  if (shared === null) return null;
  const { files: all, error, reload } = shared;
  const out = all?.filter((file) => file.source_id === id && file.removed) ?? [];
  const recordings = files.filter(({ kind }) => kind === "recording");
  const of = (recording: SourceFile) =>
    files.find(({ recording_id }) => recording_id === recording.id);
  // A transcript that belongs to a recording is in its row.
  const rows = files.filter(
    ({ recording_id }) => !recordings.some((recording) => recording.id === recording_id),
  );
  return (
    <section className="attached" aria-labelledby={title}>
      <h2 id={title}>Texts and recordings</h2>
      {error !== null && (
        <Notice tone="attention">
          <p>
            {all === null ? "They could not be read." : "This may be out of date."}{" "}
            {attachedMessage(error)}
          </p>
          <Button onClick={() => void reload()}>Try again</Button>
        </Notice>
      )}
      {all === null && error === null && <p className="quiet">Looking for them</p>}
      {all !== null && files.length === 0 && (
        <p className="quiet">
          Keep the text of this source here, to search it and to cite a page straight from it. Or
          keep a recording with its transcript, to hear the place that you cite. Only those who
          write the book can open them.
        </p>
      )}
      {rows.length > 0 && (
        <ul className="attached-files">
          {rows.map((file) => (
            <Row key={file.id} {...{ file, transcript: of(file) }} />
          ))}
        </ul>
      )}
      <OnTheirWay source={id} />
      {all !== null && !removed && (
        <div className="actions">
          <AddFile kind="text" source={id} />
          <AddFile kind="recording" source={id} />
          <AddFile kind="transcript" source={id} />
        </div>
      )}
      {out.length > 0 && <Removed files={out} />}
    </section>
  );
}

function Row({ file, transcript }: { file: SourceFile; transcript: SourceFile | undefined }) {
  const { id, source_id, kind, file_name, bytes } = file;
  const about = [
    transcript === undefined ? kindWords[kind] : "Recording with its transcript",
    ...(kind !== "recording" && file.is_ready ? [sizeWords(file)] : []),
    sizeOf(bytes),
  ];
  return (
    <li>
      <Link className="link link-tall" to={`/sources/${source_id}/files/${id}`} dir="auto">
        {file_name}
      </Link>
      <span className="quiet">{about.join(", ")}</span>
      <Reading file={file} />
    </li>
  );
}

/** How far the reading of it is, if it is not done. */
export function Reading({ file }: { file: SourceFile }) {
  const { id, is_ready, waiting, failed: unread, parts, error } = file;
  const shared = useAttached();
  const { busy, error: failed, run } = useAction();
  if (shared === null || (is_ready && waiting + unread === 0)) return null;
  // None is waiting any more, but some came to nothing.
  const isOver = is_ready && waiting === 0;
  const problem = failed ?? error;
  if (error !== null || isOver)
    return (
      <Notice tone="attention">
        <p>
          {!is_ready
            ? "It could not be read."
            : isOver
              ? `${counted(unread, "page")} of ${count(parts)} could not be read. You can also type the words yourself.`
              : `${counted(waiting, "page")} of ${count(parts)} could not be read yet.`}{" "}
          {problem !== null && attachedMessage(problem)}
        </p>
        <Button busy={busy} onClick={() => void run(() => shared.readAgain(id))}>
          Read it again
        </Button>
      </Notice>
    );
  return (
    <span role="status" className="attached-reading">
      {is_ready
        ? `${count(parts - waiting)} of ${counted(parts, "page")} can be searched. The others are pictures of their words, and are being read.`
        : "It is being read, which can take some minutes. You can go on with something else."}
    </span>
  );
}

/** Those that are being sent, or that could not be. */
export function OnTheirWay({ source }: { source: number }) {
  const shared = useAttached();
  const its = shared?.sent.filter(({ source_id }) => source_id === source) ?? [];
  if (shared === null || its.length === 0) return null;
  return (
    <ul className="attached-files">
      {its.map((one) => (
        <OnItsWay
          key={one.key}
          one={one}
          again={() => {
            shared.sendAgain(one.key);
          }}
          stop={() => {
            shared.stopSending(one.key);
          }}
        />
      ))}
    </ul>
  );
}

const waitsFor = (code: string) =>
  isEnded(code)
    ? "It goes on when you have signed in again. Keep this window open."
    : `Waiting for the ${code === "offline" ? "connection" : "server"}. It goes on by itself. Keep this window open.`;

function OnItsWay(props: { one: Sent; again: () => void; stop: () => void }) {
  const { one, again, stop } = props;
  const { key, name, kind, bytes, received, error, held, isWhole } = one;
  const id = `sent-${key}`;
  return (
    <li>
      <span id={id} className="attached-name" dir="auto">
        {name}
      </span>
      {error === null ? (
        <>
          <progress aria-labelledby={id} max={bytes} value={received} />
          <span className="quiet">
            {held !== null
              ? waitsFor(held)
              : received < bytes
                ? `${sizeOf(received)} of ${sizeOf(bytes)} is here. Keep this window open.`
                : "All of it is here. One moment."}
          </span>
        </>
      ) : (
        <Notice tone="error">
          <p>It is not here yet. {attachedMessage(error, kind)}</p>
        </Notice>
      )}
      <div className="actions">
        {error !== null && !isFinal(error) && <Button onClick={again}>Try again</Button>}
        {/* Once the server makes it part of the source, that cannot be called back. */}
        {(error !== null || !isWhole) && (
          <Button onClick={stop}>{error === null ? "Stop" : "Close"}</Button>
        )}
      </div>
    </li>
  );
}

function Removed({ files }: { files: SourceFile[] }) {
  const shared = useAttached();
  const { busy, error, run } = useAction();
  const [open, setOpen] = useState(false);
  if (shared === null) return null;
  return (
    <div className="attached-removed">
      <button
        type="button"
        className="below-open"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
      >
        {counted(files.length, "removed file")}
        <Icon name={open ? "down" : "right"} />
      </button>
      {open && (
        <ul>
          {files.map(({ id, file_name, kind }) => (
            <li key={id}>
              <span dir="auto">{file_name}</span>
              <span className="quiet">{kindWords[kind]}</span>
              <button
                type="button"
                className="link-button"
                aria-disabled={busy || undefined}
                onClick={() => void run(() => shared.putBack(id))}
              >
                Put back <span className="sr-only">{file_name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {error !== null && <p role="alert">{attachedMessage(error)}</p>}
    </div>
  );
}
