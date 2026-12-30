/** Before there is anything to check: choosing the file, sending it, and waiting for it. */

import { useId, useRef, useState, type ReactNode } from "react";
import { useAction } from "../action";
import { sizeOf } from "../exports/words";
import { importMessage } from "../messages";
import { Button, ButtonLink } from "../ui/Button";
import { Command } from "../ui/Command";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";
import type { Import } from "./types";
import type { Importing } from "./useImport";

/** An old .doc can be chosen too, so that it is said why it cannot be read. */
const ACCEPT = ".docx,.doc,application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** A button that opens the device's own window for files. */
export function ChooseFile(props: {
  accept?: string;
  kind?: "main" | "plain";
  busy?: boolean;
  children: ReactNode;
  onFile?: (file: File) => void;
  /** In place of the other, where several can be chosen at once. */
  onFiles?: (files: File[]) => void;
}) {
  const { accept = ACCEPT, kind = "main", busy = false, children, onFile, onFiles } = props;
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button kind={kind} busy={busy} onClick={() => input.current?.click()}>
        {children}
      </Button>
      <input
        ref={input}
        type="file"
        accept={accept}
        multiple={onFiles !== undefined}
        hidden
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          event.target.value = ""; // so that the same one can be chosen again
          const [file] = files;
          if (file === undefined) return;
          onFile?.(file);
          onFiles?.(files);
        }}
      />
    </>
  );
}

export function Failed({ code }: { code: string | null }) {
  if (code === null) return null;
  return (
    <Notice tone="error">
      <p>{importMessage(code)}</p>
    </Notice>
  );
}

/** `isAnother` once a book was brought in before. */
export function Begin(props: { importing: Importing; isAnother: boolean; onBack: () => void }) {
  const { importing, isAnother, onBack } = props;
  const { busy, error, run } = useAction();
  return (
    <div className="column">
      <Title>Bring in a Word file</Title>
      <p className="lead">
        Choose the Word file of your book. You are then shown what was found in it: the chapters,
        the sources, every footnote, and every place marked ##. Nothing goes into your book until
        you press “Bring it in”, and your Word file stays as it is.
      </p>
      {isAnother && (
        <p>
          The chapters of this file are added at the end of your outline. If they are to take the
          place of those from the last file, take that one out first.
        </p>
      )}
      <Failed code={error} />
      <div className="actions">
        <ChooseFile
          busy={busy}
          onFile={(file) => {
            void run(() => importing.begin(file));
          }}
        >
          Choose a Word file
        </ChooseFile>
        {isAnother && <Button onClick={onBack}>Back</Button>}
      </div>
    </div>
  );
}

/** Its bytes are on their way, or were when the page was closed. */
export function BeingSent({ importing, now }: { importing: Importing; now: Import }) {
  const { progress } = importing;
  const { busy, error, run } = useAction();
  const [other, setOther] = useState<File | null>(null);
  const id = useId();
  const { file_name, bytes } = now;
  const received = progress?.received ?? now.received;
  const stop = () => {
    void run(importing.discard);
  };
  const isStopped = progress === null || progress.is === "stopped";
  const done = `${sizeOf(received)} of ${sizeOf(bytes)}`;
  const goOn = (file: File) => {
    setOther(importing.goOn(file) ? null : file);
  };
  return (
    <div className="column">
      <Title>{isStopped ? "Your file is not here yet" : "Sending your file"}</Title>
      <div className="import-progress">
        <p id={id} dir="auto">
          {file_name}
        </p>
        <progress aria-labelledby={id} max={bytes} value={received} />
        <p className="quiet">{`${received === 0 ? `Nothing of ${sizeOf(bytes)}` : done} is here.`}</p>
      </div>
      {progress?.is === "waiting" && (
        <Notice tone="attention">
          <p role="status">
            {progress.error === "offline"
              ? "There is no connection just now. It goes on by itself as soon as there is one."
              : "The server does not answer just now. It goes on by itself as soon as it does."}
          </p>
          <Button onClick={importing.tryAgain}>Try now</Button>
        </Notice>
      )}
      {progress === null && other === null && (
        <p>
          If another window is still sending it, keep that one open, and it goes on there. If not,
          choose the same file again here, and it goes on from where it was.
        </p>
      )}
      {progress?.is === "stopped" && <Failed code={progress.error} />}
      {other !== null && (
        <Notice tone="attention">
          <p role="status" dir="auto">
            {`“${other.name}” (${sizeOf(other.size)}) is not the file that was begun. That one is “${file_name}” (${sizeOf(bytes)}).`}
          </p>
          <Button
            busy={busy}
            onClick={() => {
              void run(() => importing.replace(other));
            }}
          >
            Send the one I chose now
          </Button>
        </Notice>
      )}
      <Failed code={error} />
      {!isStopped && (
        <p>
          Keep this window open until all of it is here. You can look at other parts of the book
          meanwhile.
        </p>
      )}
      <div className="actions">
        {isStopped && <ChooseFile onFile={goOn}>Choose the same file again</ChooseFile>}
        {progress?.is === "stopped" && !needsFile(progress.error) && (
          <Button onClick={importing.tryAgain}>Try again</Button>
        )}
        <Button busy={busy} onClick={stop}>
          {isStopped ? "Send another file" : "Stop"}
        </Button>
      </div>
    </div>
  );
}
/** Whether trying again with the same one can only fail again. */
const needsFile = (code: string | null) => code === "other_file" || code === "file_changed";

export function BeingRead({ now, isLong }: { now: Import; isLong: boolean }) {
  return (
    <div className="column">
      <Title>Reading your file</Title>
      <p role="status" className="lead" dir="auto">
        {`All of “${now.file_name}” is here, and it is being read. That takes a minute or so.`}
      </p>
      <p>
        You can leave this page, or close the window. What was found is here when you come back.
      </p>
      {isLong && (
        <Notice tone="attention" title="It takes longer than it should">
          <p>
            The part of the server that reads it may not be running. To start it, the person who
            runs the book types this on the server:
          </p>
          <Command>docker compose up -d</Command>
        </Notice>
      )}
      <div className="actions">
        <ButtonLink to="/outline">Open the outline</ButtonLink>
      </div>
    </div>
  );
}

export function NotRead({ importing, now }: { importing: Importing; now: Import }) {
  const { busy, error, run } = useAction();
  return (
    <div className="column">
      <Title>This file could not be read</Title>
      <p dir="auto">{now.file_name}</p>
      <Notice tone="error">
        <p>{importMessage(now.error ?? "server_error")}</p>
      </Notice>
      <Failed code={error} />
      <div className="actions">
        <ChooseFile
          busy={busy}
          onFile={(file) => {
            void run(() => importing.replace(file));
          }}
        >
          Send another file
        </ChooseFile>
      </div>
    </div>
  );
}
