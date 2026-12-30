/** Better words for a page or a line. What was read stays beside them. */

import { useEffect, useId, useRef, useState } from "react";
import { useAction } from "../action";
import { ApiError } from "../api";
import { isInWord } from "../held";
import { attachedMessage } from "../messages";
import { useMe } from "../session";
import { Button } from "../ui/Button";
import { Notice } from "../ui/Notice";
import { keep, keptFor } from "./kept";
import type { AttachedServer } from "./server";
import type { Part } from "./types";

interface Props {
  server: AttachedServer;
  file: number;
  part: Part;
  /** What it is, such as "Words of page 12". */
  label: string;
  /** For a line of a transcript, where Enter saves. */
  oneLine?: boolean;
  /** With the part as it is now. onClose follows, unless somebody typed on meanwhile. */
  onSaved: (part: Part) => void;
  onClose: () => void;
}

/** The server takes no more in one page or line. */
export const MOST_LETTERS = 60_000;

export function Correct(props: Props) {
  const { server, file, part, label, oneLine = false, onSaved, onClose } = props;
  const { user_key } = useMe();
  const { busy, error, run } = useAction();
  const id = useId();
  const [begun] = useState(() => keptFor(user_key, file, part.n));
  const [words, setWords] = useState(begun?.words ?? part.words);
  const [before, setBefore] = useState(begun?.before ?? part.words);
  /** What somebody else has made of it meanwhile. */
  const [other, setOther] = useState<Part | null>(null);

  /** What is in the field, also for an answer that comes later. */
  const latest = useRef(words);
  const isHere = useRef(true);
  useEffect(() => {
    isHere.current = true;
    return () => {
      isHere.current = false;
    };
  }, []);

  const type = (now: string) => {
    latest.current = now;
    setWords(now);
    keep(user_key, file, part.n, now === before ? null : { before, words: now });
  };
  const save = () =>
    run(async () => {
      try {
        const saved = await server.correct(file, part.n, before, words);
        if (!isHere.current) {
          // It was closed meanwhile, and may be open again with something else in it.
          const kept = keptFor(user_key, file, part.n);
          if (kept !== null)
            keep(
              ...([user_key, file, part.n] as const),
              kept.words === words ? null : { before: saved.words, words: kept.words },
            );
          onSaved(saved);
          return;
        }
        const isAll = latest.current === words;
        const rest = { before: saved.words, words: latest.current };
        keep(user_key, file, part.n, isAll ? null : rest);
        setBefore(saved.words);
        setOther(null);
        onSaved(saved);
        if (isAll) onClose();
      } catch (cause) {
        if (!(cause instanceof ApiError && cause.code === "words_changed")) throw cause;
        const [now] = await server.parts(file, part.n, 1);
        if (now === undefined) throw cause;
        // Whoever has left has not seen them. Then it is asked again once they are back.
        if (!isHere.current) return;
        // Whoever saves again has seen them.
        setOther(now);
        setBefore(now.words);
        keep(user_key, file, part.n, { before: now.words, words: latest.current });
      }
    });
  return (
    <form
      className="attached-correct"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      onKeyDown={(event) => {
        if (isInWord(event.nativeEvent)) return;
        if (event.key === "Escape" && words === before) onClose();
        if (event.key !== "Enter" || !oneLine || !(event.target instanceof HTMLTextAreaElement))
          return;
        event.preventDefault();
        if (!busy) void save();
      }}
    >
      <div className="field">
        <label htmlFor={id}>{label}</label>
        <textarea
          id={id}
          dir="auto"
          autoFocus
          rows={oneLine ? 2 : 18}
          maxLength={MOST_LETTERS}
          value={words}
          onChange={(event) => {
            type(event.target.value);
          }}
        />
      </div>
      {begun !== null && other === null && (
        <p className="quiet">You typed this here before, and it was not saved yet.</p>
      )}
      {part.was !== null && (
        <details>
          <summary>As it was first read</summary>
          <p dir="auto" className="attached-was">
            {part.was}
          </p>
          <button
            type="button"
            className="link-button"
            onClick={() => {
              type(part.was ?? "");
            }}
          >
            Use these words
          </button>
        </details>
      )}
      {other !== null && (
        <Notice tone="attention">
          <p>
            Somebody corrected this meanwhile. It says now what is below. What you typed is still in
            the field, and takes its place if you save.
          </p>
          <p dir="auto" className="attached-was">
            {other.words}
          </p>
        </Notice>
      )}
      {error !== null && (
        <Notice tone="error">
          <p>{attachedMessage(error)}</p>
        </Notice>
      )}
      <div className="actions">
        <Button type="submit" busy={busy}>
          Save
        </Button>
        <Button
          onClick={() => {
            keep(user_key, file, part.n, null);
            if (other !== null) onSaved(other);
            onClose();
          }}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
