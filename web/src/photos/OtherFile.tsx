/** Another file for a photo, as when a better scan of it was found, and those that it had before. */

import { useEffect, useId, useReducer, useRef, useState } from "react";
import { ApiError } from "../api";
import { photoMessage, uploadMessage } from "../messages";
import { codeOf, isEnded, useSession } from "../session";
import { useReading } from "../subjects/useReading";
import { ChooseFile } from "../transfer/Send";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import type { Sent } from "../uploads/queue";
import { useUploads } from "../uploads/useUploads";
import { whenLabel } from "../writing/versions";
import { Compare } from "./Compare";
import { pixels } from "./compared";
import { faultOf } from "./incoming";
import { usePhotos } from "./PhotosProvider";
import { ACCEPT } from "./Sending";
import type { FormerFile, Look, OtherFile, Photo } from "./types";
import { Wall } from "./Wall";

export function OtherFiles({ photo }: { photo: Photo }) {
  const { server } = usePhotos(false);
  /** For a file that is chosen, or for one that it had before. */
  const [open, setOpen] = useState<"new" | FormerFile | null>(null);
  const [isDone, setDone] = useState(false);
  const id = useId();
  const { data: before } = useReading(() => server.files(photo.id), photo.file);
  const [now] = useState(Date.now);
  return (
    <>
      <div className="actions">
        <Button
          onClick={() => {
            setDone(false);
            setOpen("new");
          }}
        >
          Use another file for this photo
        </Button>
      </div>
      <p role="status" className={isDone ? "quiet" : "sr-only"}>
        {isDone && "This photo has its new file, wherever it stands. The one before is kept."}
      </p>
      {before !== null && before.length > 0 && (
        <div className="photo-files">
          <h3 id={id}>Files it had before</h3>
          <ul aria-labelledby={id}>
            {before.map((one) => (
              <li key={one.id}>
                <p>
                  <span dir="auto">{one.file_name}</span>
                  <span className="quiet">
                    {[pixels(one), `until ${whenLabel(one.replaced_at, now)}`]
                      .filter(Boolean)
                      .join(", ")}
                  </span>
                </p>
                {one.hidden_photo_id !== null && (
                  <p className="quiet">
                    If you use it again, the photo that has the other file is put back as well.
                  </p>
                )}
                <Button
                  onClick={() => {
                    setDone(false);
                    setOpen(one);
                  }}
                >
                  Use again<span className="sr-only">: {one.file_name}</span>
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {open !== null && (
        <Choose
          {...{ photo, former: open === "new" ? null : open }}
          onClose={(isDone) => {
            setOpen(null);
            setDone(isDone);
          }}
        />
      )}
    </>
  );
}

/** The server looks at a file in a second or two. */
const AGAIN_MS = 1_000;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Whether someone has changed what was seen of the file, or it was too long ago. */
const isOvertaken = (cause: unknown) =>
  cause instanceof ApiError && ["file_is_photo", "file_not_seen"].includes(cause.code);

interface Asked {
  file: OtherFile;
  seen: Look;
}

function Choose(props: {
  photo: Photo;
  /** One that it had before. Without it a file is chosen here. */
  former: FormerFile | null;
  onClose: (isDone: boolean) => void;
}) {
  const { photo, former, onClose } = props;
  const { photos, useFile, server } = usePhotos(false);
  const { ended } = useSession();
  const { queue } = useUploads();
  const [sending, setSending] = useState<Sent | null>(null);
  const [isLooking, setLooking] = useState(former !== null);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [inLibrary, setInLibrary] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isBusy, setBusy] = useReducer((_: boolean, now: boolean) => now, false);
  const stop = useRef(new AbortController());
  const close = () => {
    onClose(false);
  };
  const failed = (cause: unknown) => {
    const code = codeOf(cause);
    if (isEnded(code)) ended(code);
    setError(photoMessage(code));
  };

  /** Nothing is changed by it. */
  const lookAt = async (file: OtherFile) => {
    const { signal } = stop.current;
    const isOver = () => signal.aborted;
    setLooking(true);
    setError(null);
    try {
      let seen = await server.look(photo.id, file);
      while (seen.state === "waits") {
        await pause(AGAIN_MS);
        if (isOver()) return;
        seen = await server.look(photo.id, file);
      }
      if (!isOver()) setAsked({ file, seen });
    } catch (cause) {
      if (!isOver()) failed(cause);
    } finally {
      if (!isOver()) setLooking(false);
    }
  };
  const begin = useRef(lookAt);
  useEffect(() => {
    begin.current = lookAt;
  });
  const formerId = former?.id;
  useEffect(() => {
    const now = new AbortController();
    stop.current = now;
    if (formerId !== undefined) void begin.current({ file_id: formerId });
    return () => {
      now.abort(); // what is not here by then is not wanted any more
    };
  }, [formerId]);

  const use = async ({ file, seen }: Asked) => {
    setBusy(true);
    setError(null);
    try {
      await useFile(photo.id, file, seen.hides !== null);
      onClose(true);
    } catch (cause) {
      // Something about it is another by now, and is to be seen first.
      if (isOvertaken(cause)) await lookAt(file);
      else failed(cause);
    } finally {
      setBusy(false);
    }
  };
  const send = async (file: File) => {
    const fault = faultOf(file);
    setError(fault === null ? null : uploadMessage(fault));
    if (fault !== null) return;
    const { signal } = stop.current;
    let upload_id: number;
    try {
      upload_id = await queue.sendFile("photo", file, setSending, signal);
    } catch (cause) {
      if (!signal.aborted) setError(uploadMessage(codeOf(cause)));
      return;
    } finally {
      setSending(null);
    }
    await lookAt({ upload_id });
  };

  if (asked !== null)
    return (
      <Compare
        key="compare"
        {...{ photo, error, busy: isBusy, seen: asked.seen }}
        other={photos?.find(({ id }) => id === asked.seen.hides) ?? null}
        putsBack={"file_id" in asked.file && (former?.hidden_photo_id ?? null) !== null}
        onUse={() => void use(asked)}
        onOther={() => {
          setAsked(null);
          setError(null);
        }}
        onClose={close}
      />
    );
  if (inLibrary)
    return (
      <Dialog key="library" title="Which photo has the better file?" onClose={close}>
        <Wall
          head={<Button onClick={close}>Cancel</Button>}
          isOffered={(one) => one.id !== photo.id}
          onChoose={({ id }) => {
            setInLibrary(false);
            void lookAt({ photo_id: id });
          }}
        />
      </Dialog>
    );
  return (
    <Dialog key="file" title="Use another file for this photo" onClose={close}>
      <p>
        For when you have a better scan. First you see it beside the one that is there. The photo
        then gets it wherever it stands in the book, and all that is written about it stays. The
        file that it has now is kept, and you can go back to it.
      </p>
      {sending !== null && (
        <div className="import-progress">
          <p dir="auto">{sending.name}</p>
          <progress aria-label="How much of it is here" max={100} value={sending.percent} />
          <p className="quiet" role="status">
            {sending.is === "held"
              ? "There is no connection just now. It goes on by itself."
              : "Keep this window open until all of it is here."}
          </p>
        </div>
      )}
      <p className="quiet" role="status">
        {isLooking &&
          "The server is looking at the file, and nothing is changed yet. If it is busy with something else, this can take some minutes."}
      </p>
      {error !== null && (
        <p role="alert" className="field-error">
          {error}
        </p>
      )}
      <div className="actions">
        <ChooseFile
          accept={ACCEPT}
          busy={isLooking || sending !== null}
          onFile={(file) => void send(file)}
        >
          Choose a file
        </ChooseFile>
        {sending === null && !isLooking && (
          <Button
            onClick={() => {
              setError(null);
              setInLibrary(true);
            }}
          >
            Choose one of your photos
          </Button>
        )}
        <Button onClick={close}>Cancel</Button>
      </div>
    </Dialog>
  );
}
