/** Another file for a photo, as when a better scan of it was found, and those that it had before. */

import { useEffect, useId, useReducer, useRef, useState } from "react";
import { useAction } from "../action";
import { ApiError } from "../api";
import { photoMessage, uploadMessage } from "../messages";
import { codeOf, isEnded, useSession } from "../session";
import { useReading } from "../subjects/useReading";
import { ChooseFile } from "../transfer/Send";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Notice } from "../ui/Notice";
import type { Sent } from "../uploads/queue";
import { useUploads } from "../uploads/useUploads";
import { whenLabel } from "../writing/versions";
import { count } from "../writing/words";
import { faultOf } from "./incoming";
import { usePhotos } from "./PhotosProvider";
import { Picture } from "./Picture";
import { ACCEPT } from "./Sending";
import type { OtherFile, Photo, Short } from "./types";
import { Wall } from "./Wall";

const pixels = ({ width, height }: Pick<Short, "width" | "height">) =>
  width === null || height === null ? null : `${count(width)} by ${count(height)} pixels`;

export function OtherFiles({ photo }: { photo: Photo }) {
  const { useFile, server } = usePhotos(false);
  const { busy, error, run } = useAction();
  const [isOpen, setOpen] = useState(false);
  /** Of a file that it had before, and that is another photo by now. */
  const [asked, setAsked] = useState<Asked | null>(null);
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
            setOpen(true);
          }}
        >
          Use another file for this photo
        </Button>
      </div>
      <p role="status" className={isDone ? "quiet" : "sr-only"}>
        {isDone && "This photo has its new file, wherever it stands. The one before is kept."}
      </p>
      {error !== null && (
        <Notice tone="error">
          <p>{photoMessage(error)}</p>
        </Notice>
      )}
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
                  busy={busy}
                  onClick={() =>
                    void run(async () => {
                      setDone(false);
                      const file = { file_id: one.id };
                      try {
                        await useFile(photo.id, file, false);
                      } catch (cause) {
                        const other = otherIn(cause);
                        if (other === null) throw cause;
                        setAsked({ file, other });
                      }
                    })
                  }
                >
                  Use again<span className="sr-only">: {one.file_name}</span>
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {(isOpen || asked !== null) && (
        <Choose
          {...{ photo, asks: asked }}
          onClose={(isDone) => {
            setOpen(false);
            setAsked(null);
            setDone(isDone);
          }}
        />
      )}
    </>
  );
}

/** What is to be done once it is agreed that another photo is hidden. */
interface Asked {
  file: OtherFile;
  other: number;
}

/** The photo to ask about, if that is what the server wants. */
const otherIn = (cause: unknown) =>
  cause instanceof ApiError && cause.code === "file_is_photo" ? cause.photo : null;

function Choose(props: { photo: Photo; asks: Asked | null; onClose: (isDone: boolean) => void }) {
  const { photo, asks, onClose } = props;
  const { photos, useFile } = usePhotos(false);
  const { ended } = useSession();
  const { queue } = useUploads();
  const [sending, setSending] = useState<Sent | null>(null);
  const [asked, setAsked] = useState(asks);
  const [inLibrary, setInLibrary] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isBusy, setBusy] = useReducer((_: boolean, now: boolean) => now, false);
  const stop = useRef(new AbortController());
  useEffect(() => {
    const now = new AbortController();
    stop.current = now;
    return () => {
      now.abort(); // what is not here by then is not wanted any more
    };
  }, []);
  const close = () => {
    onClose(false);
  };

  const use = async (file: OtherFile, agreed: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await useFile(photo.id, file, agreed);
      onClose(true);
    } catch (cause) {
      const code = codeOf(cause);
      if (isEnded(code)) ended(code);
      const other = otherIn(cause);
      if (other !== null) setAsked({ file, other });
      else setError(photoMessage(code));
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
    await use({ upload_id }, false);
  };

  const failed = error !== null && (
    <p role="alert" className="field-error">
      {error}
    </p>
  );
  if (asked !== null) {
    const other = photos?.find(({ id }) => id === asked.other);
    const isSmaller = (other?.width ?? Infinity) < (photo.width ?? 0);
    return (
      <Dialog key="asked" title="This file is another of your photos" calm onClose={close}>
        {other !== undefined && (
          <figure className="photo-other">
            <Picture photo={other} size="small" alt="" />
            <figcaption>
              <span dir="auto">{other.words.trim() || other.file_name}</span>
              <span className="quiet">{pixels(other)}</span>
            </figcaption>
          </figure>
        )}
        {isSmaller && (
          <p>{`This one is smaller than the file that your photo has now, which has ${pixels(photo) ?? ""}.`}</p>
        )}
        <p>
          The same picture would be in your library twice. So if you use its file here, that other
          photo is removed from the library. Nothing is lost: it is kept with all that is written
          about it, and comes back if you use the earlier file again.
        </p>
        <p>
          What is written about this photo stays. Only what is empty is filled in from the other.
        </p>
        {failed}
        <div className="actions">
          <Button kind="main" busy={isBusy} onClick={() => void use(asked.file, true)}>
            Use its file here
          </Button>
          <Button onClick={close}>Cancel</Button>
        </div>
      </Dialog>
    );
  }
  if (inLibrary)
    return (
      <Dialog key="library" title="Which photo has the better file?" onClose={close}>
        <Wall
          head={<Button onClick={close}>Cancel</Button>}
          isOffered={(one) => one.id !== photo.id}
          onChoose={({ id }) => {
            setAsked({ file: { photo_id: id }, other: id });
          }}
        />
      </Dialog>
    );
  return (
    <Dialog key="file" title="Use another file for this photo" onClose={close}>
      <p>
        For when you have a better scan. The photo gets it wherever it stands in the book, and all
        that is written about it stays. The file that it has now is kept, and you can go back to it.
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
      {failed}
      <div className="actions">
        <ChooseFile
          accept={ACCEPT}
          busy={isBusy || sending !== null}
          onFile={(file) => void send(file)}
        >
          Choose a file
        </ChooseFile>
        {sending === null && (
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
