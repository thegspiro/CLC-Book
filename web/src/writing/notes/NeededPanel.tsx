/** The details of a source that is still needed. */

import { Button } from "../../ui/Button";
import { NoteField } from "../NoteField";
import { MARK_NOTE_LENGTH } from "../notes";

interface Props {
  /** The words it is needed for. */
  claim: string;
  note: string;
  editable: boolean;
  onNote: (words: string, visit: number) => void;
  onChoose: () => void;
  onRemove: () => void;
}

export function NeededPanel({ claim, note, editable, onNote, onChoose, onRemove }: Props) {
  return (
    <>
      <div>
        {claim !== "" && (
          <h3 className="about-title note-claim" dir="auto">
            {claim}
          </h3>
        )}
        <p className="quiet">Not cited yet</p>
      </div>
      {/* Someone who only reviews is not told what is in it. */}
      {(editable || note !== "") && (
        <NoteField
          label="What you suspect, and where to look"
          value={note}
          {...{ editable, rows: 4, limit: MARK_NOTE_LENGTH, onChange: onNote }}
        />
      )}
      {editable && (
        <>
          <div className="note-actions">
            <Button onClick={onChoose}>Choose source</Button>
            <Button onClick={onRemove}>Remove mark</Button>
          </div>
          <p className="quiet">
            This has no footnote number. Choosing a source turns it into a footnote. What you write
            here is private, and never prints.
          </p>
        </>
      )}
    </>
  );
}
