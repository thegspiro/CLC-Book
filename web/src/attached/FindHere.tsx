/** Finds words in what is open. */

import { useId, type ReactNode } from "react";
import { attachedMessage } from "../messages";
import { Button } from "../ui/Button";
import { counted } from "../writing/words";
import type { Match } from "./types";
import { MOST, type useFoundIn } from "./useFoundIn";

interface Props {
  label: string;
  words: string;
  onWords: (words: string) => void;
  finding: ReturnType<typeof useFoundIn>;
  /** What to do with each place. */
  children: (match: Match, index: number) => ReactNode;
}

export function FindHere({ label, words, onWords, finding, children }: Props) {
  const { isLong, found, error, again } = finding;
  const id = useId();
  const [file] = found?.files ?? [];
  const matches = file?.matches ?? [];
  const total = found?.total ?? 0;
  let say = "";
  if (isLong && error === null) {
    if (found === null) say = "Looking for it";
    else if (total === 0) say = "These words are not in it.";
    else if (matches.length < total)
      say = `${counted(total, "place")}. These are the first ${matches.length}.`;
    else say = counted(total, "place");
  }
  return (
    <div className="attached-find" role="search">
      <div className="field">
        <label htmlFor={id}>{label}</label>
        <input
          id={id}
          type="search"
          autoComplete="off"
          enterKeyHint="search"
          dir="auto"
          maxLength={MOST}
          value={words}
          onChange={(event) => {
            onWords(event.target.value.replace(/\p{Cc}/gu, " "));
          }}
        />
      </div>
      <p role="status" className="quiet">
        {say}
      </p>
      {error !== null && (
        <div className="attached-find-failed">
          <p role="alert">{attachedMessage(error)}</p>
          <Button onClick={again}>Try again</Button>
        </div>
      )}
      {matches.length > 0 && (
        <ul className="attached-places">
          {matches.map((match, index) => (
            <li key={`${match.n}-${match.start}`}>{children(match, index)}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A place with what stands around it. */
export function Around({ match }: { match: Match }) {
  return (
    <span dir="auto" className="find-words">
      {match.before}
      <mark>{match.words}</mark>
      {match.after}
    </span>
  );
}
