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
  onPlace: (place: Locator) => void;
}

export function InItsText({ source, onPlace }: Props) {
  const files = filesOf(useAttached()?.files, source).filter(
    // One without pages has nothing to cite but the whole.
    ({ kind, is_ready, has_pages }) => is_ready && (kind === "transcript" || has_pages),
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
  const its = (found?.files ?? []).flatMap(({ file_id, count, matches }) => {
    const file = files.find(({ id }) => id === file_id);
    return file === undefined ? [] : [{ file, count, matches }];
  });
  const total = its.reduce((sum, { count }) => sum + count, 0);
  const listed = its.reduce((sum, { matches }) => sum + matches.length, 0);
  let say = "";
  if (words.trim() !== "" && words.trim().length < LEAST) say = "Type one more letter to begin.";
  else if (isLong && error === null)
    say =
      found === null
        ? "Looking for it"
        : total === 0
          ? "These words are not in it."
          : `${counted(total, "place")}${total > listed ? `. Only ${listed} are listed. More words find fewer.` : ""}`;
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
      {total > 0 && (
        <ul className="attached-places">
          {its.flatMap(({ file, matches }) =>
            matches.map((match) => {
              const { n, last, start, starts_ms, ends_ms } = match;
              const place = locatorAt(file, { n, last, ms: starts_ms, ends: ends_ms });
              const where = (
                <span className="quiet">
                  {starts_ms === null ? placeName(file, n) : timeWords(starts_ms)}
                </span>
              );
              if (place === null)
                return (
                  <li key={`${file.id}-${n}-${start}`} className="attached-no-number">
                    {where} <span className="quiet">has no page number.</span>{" "}
                    <Around match={match} />
                  </li>
                );
              return (
                <li key={`${file.id}-${n}-${start}`}>
                  <button
                    type="button"
                    onClick={() => {
                      onPlace(place);
                    }}
                  >
                    {where}
                    <Around match={match} />
                  </button>
                </li>
              );
            }),
          )}
        </ul>
      )}
    </div>
  );
}
