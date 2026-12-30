/** Which source a footnote means, and where in it. */

import { useEffect, useId, useRef, useState } from "react";
import { PlaceField } from "../writing/notes/PlaceField";
import { PLACE_LENGTH } from "../writing/notes/shape";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { counted } from "../writing/words";
import { AFTER_LENGTH, keepingWords, type SeenNote } from "./book";
import type { Desk } from "./desk";
import { Suggested, typedRuns } from "./parts";
import { asSource, PickWork, WorkName, type Picked } from "./PickWork";
import type { Answer } from "./types";
import { Runs } from "../sources/Runs";

export function ChooseSource(props: {
  desk: Desk;
  seen: SeenNote;
  /** What is to stand after the source so far. */
  suffix: string;
  onDone: (answers: Answer[]) => void;
  onClose: () => void;
}) {
  const { desk, seen, suffix, onDone, onClose } = props;
  const [picked, setPicked] = useState<Picked | null>(null);
  const [locator, setLocator] = useState(seen.locator);
  const [after, setAfter] = useState(suffix);
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  // What had the focus goes away with each step.
  const was = useRef(picked);
  useEffect(() => {
    if (was.current === picked) return;
    was.current = picked;
    box.current?.querySelector<HTMLElement>("[data-focus]")?.focus();
  }, [picked]);
  const { work: before } = seen;
  /** With a source of the library, all the footnotes of the one that was found go to it. */
  const along = before?.notes.length ?? 0;
  const isHere = before === null || before.notes.includes(seen);
  const others = isHere ? along - 1 : along;
  const answer = (work: string): Answer => ({
    ...{ kind: "note", item: seen.id },
    value: {
      ...{ as: "source", work, suffix: after.trim() },
      locator:
        locator === null || locator.value.trim() === ""
          ? null
          : { ...locator, value: locator.value.slice(0, PLACE_LENGTH) },
    },
  });
  const typed = (
    <>
      <p className="import-before" dir="auto">
        <Runs runs={typedRuns(seen.note.content)} />
      </p>
      <Suggested words={seen.note.suggested} source="open" />
    </>
  );
  return (
    <Dialog title="Which source is meant?" onClose={onClose}>
      <div ref={box} className="import-choose">
        {typed}
        {picked === null ? (
          <PickWork
            desk={desk}
            first={before?.isSkipped === true ? null : before}
            withLibrary
            onPick={setPicked}
            onCancel={onClose}
          />
        ) : (
          <form
            className="source-picker"
            onSubmit={(event) => {
              event.preventDefault();
              if (picked.work !== null) onDone([answer(picked.work.key)]);
              else if (before !== null && !before.isSkipped)
                onDone([
                  { kind: "work", item: before.key, value: { source_id: picked.source.id } },
                  answer(before.key),
                ]);
            }}
          >
            <p className="source-picked">
              <WorkName
                source={picked.work === null ? picked.source : asSource(picked.work)}
                isInLibrary={picked.work?.isInLibrary ?? true}
              />
            </p>
            {picked.work === null && (before === null || before.isSkipped) ? (
              <>
                <p>
                  Your Word file does not speak of this source, so it cannot be put in here. Keep
                  your words for now. Once the book is in, you can choose this source in the
                  footnote itself.
                </p>
                <div className="actions">
                  <Button
                    onClick={() => {
                      setPicked(null);
                    }}
                  >
                    Choose another
                  </Button>
                  <Button
                    kind="main"
                    data-focus=""
                    onClick={() => {
                      onDone([keepingWords(seen.id)]);
                    }}
                  >
                    Keep my words
                  </Button>
                </div>
              </>
            ) : (
              <>
                <PlaceField
                  value={locator}
                  editable
                  onChange={(place) => {
                    setLocator(place);
                    return true;
                  }}
                />
                <div className="field">
                  <label htmlFor={id}>Words after it</label>
                  <input
                    id={id}
                    type="text"
                    autoComplete="off"
                    dir="auto"
                    maxLength={AFTER_LENGTH}
                    value={after}
                    onChange={(event) => {
                      setAfter(event.target.value);
                    }}
                  />
                </div>
                {picked.work === null && others > 0 && (
                  <p>
                    {`Your Word file has ${counted(others, "other footnote")} for the source that was found here. ${others === 1 ? "It goes" : "They go"} to this one too. If only this footnote means it, press Choose another, or Cancel and keep your words.`}
                  </p>
                )}
                <div className="actions">
                  <Button onClick={onClose}>Cancel</Button>
                  <Button
                    onClick={() => {
                      setPicked(null);
                    }}
                  >
                    Choose another
                  </Button>
                  <Button kind="main" type="submit" data-focus="">
                    {picked.work === null && others > 0
                      ? `Use it for all ${others + 1}`
                      : "Use this source"}
                  </Button>
                </div>
              </>
            )}
          </form>
        )}
      </div>
    </Dialog>
  );
}
