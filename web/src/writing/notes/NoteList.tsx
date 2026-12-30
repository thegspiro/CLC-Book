/** The footnotes under a text, as the book prints them. The numbers lead to their places. */

import { useRef, useState, type KeyboardEvent } from "react";
import { Runs } from "../../sources/Runs";
import { Button } from "../../ui/Button";
import type { Printed } from "./useNotes";

interface Props {
  printed: Pick<Printed, "lines" | "wait">;
  /** The note that the cursor is at. */
  current?: string | null;
  /** One of the numbers was pressed. */
  onNumber: (id: string) => void;
  tryAgain: () => void;
}

export function NoteList({ printed, current = null, onNumber, tryAgain }: Props) {
  const { lines, wait } = printed;
  const list = useRef<HTMLOListElement>(null);
  // One stop for the Tab key, as there may be a hundred between the text and its details.
  const [stop, setStop] = useState<string | null>(null);
  if (lines.length === 0) return null;
  const first = [stop, current].find((id) => lines.some((line) => line.id === id)) ?? lines[0]?.id;
  const onKeyDown = (event: KeyboardEvent) => {
    const all = [...(list.current?.querySelectorAll("button") ?? [])];
    const now = all.findIndex((one) => one === document.activeElement);
    const to = { ArrowDown: now + 1, ArrowUp: now - 1, Home: 0, End: all.length - 1 }[event.key];
    if (now === -1 || to === undefined) return;
    event.preventDefault();
    all[to]?.focus();
  };
  return (
    <section aria-label="Footnotes" className="note-list" aria-busy={wait === "loading"}>
      {wait === "loading" ? (
        <>
          <p className="quiet note-list-wait">Getting the footnotes ready</p>
          {/* For a page that is printed before that. */}
          <ol className="note-list-plain">
            {lines.map(({ id, number, runs }) => (
              <li key={id}>
                <span dir="auto">
                  {`${number}. `}
                  <Runs runs={runs} />
                </span>
              </li>
            ))}
          </ol>
        </>
      ) : (
        <ol ref={list} onKeyDown={onKeyDown}>
          {lines.map(({ id, number, runs, unsure }) => (
            <li key={id} id={`note-${id}`} aria-current={id === current ? "location" : undefined}>
              <span dir="auto">
                <button
                  type="button"
                  tabIndex={id === first ? 0 : -1}
                  aria-label={`Footnote ${number}, go to it in the text`}
                  onFocus={() => {
                    setStop(id);
                  }}
                  onClick={() => {
                    onNumber(id);
                  }}
                >
                  <span>{`${number}.`}</span>
                </button>{" "}
                <Runs runs={runs} />
              </span>
              {unsure && <span className="note-list-unsure"> Not checked yet</span>}
            </li>
          ))}
        </ol>
      )}
      {wait === "failed" && (
        <div className="note-list-wait">
          <p>These are not yet as the book prints them. What is needed for that did not load.</p>
          <Button onClick={tryAgain}>Try again</Button>
        </div>
      )}
    </section>
  );
}
