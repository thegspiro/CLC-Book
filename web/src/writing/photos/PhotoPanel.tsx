/** The details of the photo that is selected: its size, its caption, and where it stands. */

import { useId, useRef, useState } from "react";
import { Button, ButtonLink } from "../../ui/Button";
import { NoteWords, type Words } from "../notes/NoteWords";
import type { Stored } from "../sent";
import { captionOf } from "./commands";
import type { KnownPhoto } from "./facts";
import { captionHere, plainCaption, sayOf } from "./look";
import { isSmall, sizes, type Caption, type PhotoAttrs, type PhotoSize } from "./shape";

const names: Record<PhotoSize, string> = {
  text: "As wide as the text",
  half: "Half as wide as the text",
  page: "On a page of its own",
};

/** What would print well, if this size does not. */
function adviceOn(size: PhotoSize, { width, height }: KnownPhoto): string | null {
  if (!isSmall(size, width, height)) return null;
  const say = "This photo is too small to print well at this size.";
  return size !== "half" && !isSmall("half", width, height)
    ? `${say} ${names.half} it prints well.`
    : `${say} If you have a larger file of it, add that to your photos.`;
}

export interface PhotoActions {
  editable: boolean;
  onChange: (
    id: string,
    to: { size?: PhotoSize; caption?: PhotoAttrs["caption"] },
    visit?: number,
  ) => Stored;
  /** Answers with what it says of the new place. */
  onMove: (id: string, by: 1 | -1) => string;
  onRemove: (id: string) => void;
}

interface Props extends PhotoActions {
  attrs: PhotoAttrs;
  known: KnownPhoto | "none" | null;
  canMove: { up: boolean; down: boolean };
}

export function PhotoPanel(props: Props) {
  const { attrs, known, editable, canMove, onChange, onMove, onRemove } = props;
  const { id: place, photo_id, size, caption } = attrs;
  const id = useId();
  const [moved, setMoved] = useState("");
  const [isLong, setLong] = useState(false);
  /** The one for this place that gave way to that of the library, for as long as this is open. */
  const own = useRef<Caption | null>(null);
  const isThere = known !== null && known !== "none";
  const say = sayOf(known);
  const advice = isThere && say === null ? adviceOn(size, known) : null;
  const words = plainCaption(captionHere(attrs, known)).trim();
  const move = (by: 1 | -1, name: string, can: boolean) => (
    <Button
      // It keeps the focus where there is no further to go.
      busy={!can}
      onClick={() => {
        setMoved(onMove(place, by));
      }}
    >
      {name}
    </Button>
  );
  return (
    <section className="about about-photo" aria-label="Photo">
      {say !== null && (
        <p className={known === null ? "quiet" : "note-problem"}>
          {say}
          {isThere && known.removed && " It is not printed. Open it to put it back."}
          {known === "none" && " It is not printed."}
        </p>
      )}
      <fieldset className="photo-sizes">
        <legend>Size</legend>
        {(Object.keys(sizes) as PhotoSize[]).map((one) => (
          <label key={one} className="tick">
            <input
              type="radio"
              name={`${id}-size`}
              checked={one === size}
              aria-disabled={!editable || undefined}
              aria-describedby={advice !== null && one === size ? `${id}-advice` : undefined}
              onChange={() => {
                if (editable) onChange(place, { size: one });
              }}
            />
            {names[one]}
          </label>
        ))}
      </fieldset>
      {advice !== null && (
        <p id={`${id}-advice`} className="note-problem">
          {advice}
        </p>
      )}
      <div className="about-caption">
        <h3>Caption</h3>
        <label className="tick">
          <input
            type="checkbox"
            checked={caption === null}
            aria-disabled={!editable || undefined}
            onChange={() => {
              if (!editable) return;
              setLong(false);
              if (caption !== null) {
                own.current = caption;
                onChange(place, { caption: null });
                return;
              }
              // To be changed for this place, and not to be written anew.
              onChange(place, { caption: own.current ?? (isThere ? known.caption : []) });
            }}
          />
          Use the caption of the library
        </label>
        {caption === null ? (
          <p dir="auto" className={words === "" ? "quiet" : undefined}>
            {words === "" && isThere ? "It has no caption there yet." : words}
          </p>
        ) : (
          <>
            <p className="quiet">Caption for this place</p>
            <NoteWords
              key={place}
              label="Caption for this place"
              isNew
              onlyLooks
              value={caption as Words}
              editable={editable}
              onChange={(given, visit) => {
                const own = captionOf(given as Caption);
                setLong(own === null);
                return own !== null && onChange(place, { caption: own }, visit);
              }}
            />
            {isLong && (
              <p role="alert" className="field-error">
                A caption has at most 2,000 characters, so that was not taken.
              </p>
            )}
            {words === "" && <p className="quiet">The photo stands without a caption here.</p>}
          </>
        )}
        {isThere && known.credit !== "" && (
          <p className="quiet" dir="auto">
            Credit: {known.credit}
          </p>
        )}
      </div>
      {editable && (
        <div className="note-actions">
          {move(-1, "Move up", canMove.up)}
          {move(1, "Move down", canMove.down)}
        </div>
      )}
      <p className="sr-only" role="status">
        {moved}
      </p>
      <div className="note-actions">
        {known !== "none" && <ButtonLink to={`/photos/${photo_id}`}>Open the photo</ButtonLink>}
        {editable && (
          <Button
            onClick={() => {
              onRemove(place);
            }}
          >
            Take out of the text
          </Button>
        )}
      </div>
    </section>
  );
}
