/** Finds the page or the time to cite by the words that stand there. */

import { useEffect, useRef, useState } from "react";
import type { Locator } from "../../../../citations/src/types.ts";
import { filesOf, useAttached } from "../../attached/AttachedProvider";
import { Around } from "../../attached/FindHere";
import { useFoundIn, LEAST, MOST } from "../../attached/useFoundIn";
import { locatorAt, placeName, timeWords } from "../../attached/words";
import { attachedMessage } from "../../messages";
import { counted } from "../words";

interface Props {
  source: number;
  onPlace: (place: Locator | null) => void;
}

export function InItsText({ source, onPlace }: Props) {
  const files = filesOf(useAttached()?.files, source).filter(
    ({ kind, is_ready }) => kind !== "recording" && is_ready,
  );
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  if (files.length === 0) return null;
  const what = files.every(({ kind }) => kind === "transcript") ? "time" : "page";
  return (
    <div className="note-in-text">
      <button
        ref={button}
        type="button"
        className="tool tool-words"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
      >
        {`Find the ${what} by its words`}
      </button>
      {open && (
        <Finding
          {...{ source, files }}
          onPlace={(place) => {
            onPlace(place);
            setOpen(false);
            button.current?.focus();
          }}
        />
      )}
    </div>
  );
}

function Finding(props: Props & { files: ReturnType<typeof filesOf> }) {
  const { source, files, onPlace } = props;
  const [words, setWords] = useState("");
  const { found, isLong, error } = useFoundIn(words, { source });
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    field.current?.focus();
  }, []);
  let say = "";
  if (words.trim() !== "" && words.trim().length < LEAST) say = "Type one more letter to begin.";
  else if (isLong && error === null)
    say =
      found === null
        ? "Looking for it"
        : found.total === 0
          ? "These words are not in it."
          : counted(found.total, "place");
  return (
    <div className="note-finding">
      <input
        ref={field}
        type="search"
        aria-label="Words that stand there"
        placeholder="Words that stand there"
        autoComplete="off"
        dir="auto"
        maxLength={MOST}
        value={words}
        onChange={(event) => {
          setWords(event.target.value.replace(/\p{Cc}/gu, " "));
        }}
        onKeyDown={(event) => {
          // In the dialog it would put the footnote in.
          if (event.key === "Enter") event.preventDefault();
        }}
      />
      <p role={error === null ? "status" : "alert"} className="quiet">
        {error === null ? say : attachedMessage(error)}
      </p>
      {found !== null && found.total > 0 && (
        <ul className="attached-places">
          {found.files.flatMap(({ file_id, matches }) => {
            const file = files.find(({ id }) => id === file_id);
            if (file === undefined) return [];
            return matches.map((match) => {
              const { n, last, start, starts_ms } = match;
              const place = locatorAt(file, { n, last, ms: starts_ms });
              return (
                <li key={`${file_id}-${n}-${start}`}>
                  <button
                    type="button"
                    onClick={() => {
                      onPlace(place);
                    }}
                  >
                    <span className="quiet">
                      {starts_ms === null ? placeName(file, n) : timeWords(starts_ms)}
                    </span>
                    <Around match={match} />
                  </button>
                </li>
              );
            });
          })}
        </ul>
      )}
    </div>
  );
}
