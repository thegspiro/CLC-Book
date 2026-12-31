/** A new file for a photo beside the one that it has, before anything is changed. */

import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Notice } from "../ui/Notice";
import { compared, pixels } from "./compared";
import { Picture } from "./Picture";
import { lookOf } from "./server";
import type { Look, Photo, Short } from "./types";
import { whyNotShown } from "./words";

interface Props {
  photo: Photo;
  seen: Look;
  /** The photo of its own that has this file, and is hidden for it. */
  other: Pick<Short, "words" | "file_name"> | null;
  /** Whether a photo that was hidden comes back by it. */
  putsBack: boolean;
  busy: boolean;
  error: string | null;
  onUse: () => void;
  onOther: () => void;
  onClose: () => void;
}

export function Compare(props: Props) {
  const { photo, seen, other, putsBack, busy, error, onUse, onOther, onClose } = props;
  const isFine = seen.state === "ready";
  const differs = isFine ? compared(photo, seen) : [];
  return (
    <Dialog
      title={isFine ? "Is this the better file?" : "This file cannot be used"}
      onClose={onClose}
      calm
    >
      <div className="photo-pair">
        <figure>
          <div className="photo-pair-frame">
            <Picture photo={photo} size="large" alt="" />
          </div>
          <figcaption>
            <span>The file it has now</span>
            <span dir="auto">{photo.file_name}</span>
            <span className="quiet">{pixels(photo) ?? "Its size is not known"}</span>
          </figcaption>
        </figure>
        <figure>
          <div className="photo-pair-frame">
            {isFine ? (
              <img
                src={`/api${lookOf(seen, "large")}`}
                alt=""
                width={seen.width ?? undefined}
                height={seen.height ?? undefined}
              />
            ) : (
              <span className="photo-none">
                <span>Cannot be shown</span>
              </span>
            )}
          </div>
          <figcaption>
            <span>The other file</span>
            <span dir="auto">{seen.file_name}</span>
            <span className="quiet">{pixels(seen) ?? "Its size is not known"}</span>
          </figcaption>
        </figure>
      </div>
      {!isFine && (
        <Notice tone="error">
          <p>
            {whyNotShown(seen.problem)}. So nothing was changed, and your photo keeps the file that
            it has now.
          </p>
        </Notice>
      )}
      {differs.length > 0 && (
        <Notice tone="attention">
          {differs.map((words) => (
            <p key={words}>{words}</p>
          ))}
        </Notice>
      )}
      {isFine && other !== null && (
        <>
          <p dir="auto">
            {`This file is another of your photos: “${other.words.trim() || other.file_name}”. The same picture would be in your library twice. So if you use its file here, that other photo is removed from the library. Nothing is lost: it is kept with all that is written about it, and comes back if you use the earlier file again.`}
          </p>
          <p>
            What is written about this photo stays. Only what is empty is filled in from the other.
          </p>
        </>
      )}
      {isFine && putsBack && (
        <p>If you use it again, the photo that has the other file is put back as well.</p>
      )}
      {error !== null && (
        <p role="alert" className="field-error">
          {error}
        </p>
      )}
      <div className="actions">
        {isFine && (
          <Button kind="main" busy={busy} onClick={onUse}>
            Use this file
          </Button>
        )}
        <Button onClick={onOther}>Choose another file</Button>
        <Button onClick={onClose}>Cancel</Button>
      </div>
    </Dialog>
  );
}
