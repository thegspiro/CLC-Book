/** What was kept of a passage: what is said there, and notes that only the writers see. */

import { useEffect, useId, useRef, useState } from "react";
import { useAction } from "../action";
import { ApiError } from "../api";
import { attachedMessage } from "../messages";
import { useMe } from "../session";
import { Button } from "../ui/Button";
import { Notice } from "../ui/Notice";
import { keepNote, keptNote } from "./kept";
import type { AttachedServer } from "./server";
import type { Passage } from "./types";

interface Props {
  passage: Passage;
  source: number;
  server: AttachedServer;
  change: (id: number, what: Partial<Passage>) => void;
}

/** The server takes no more in one note. */
const MOST_LETTERS = 20_000;
/** More of it is folded together. */
const SHORT = 300;

export function PassageView(props: Props) {
  const { passage, server, change } = props;
  const { words, now } = passage;
  const { busy, error, run } = useAction();
  const update = (
    <Button
      busy={busy}
      onClick={() => {
        void run(async () => {
          const { words, words_at, now } = await server.copyWords(passage.id);
          change(passage.id, { words, words_at, now });
        });
      }}
    >
      {words === "" ? "Copy the words" : "Update the copy"}
    </Button>
  );
  return (
    <div className="passage">
      {words !== "" && (
        <details open={words.length <= SHORT}>
          <summary>What was said</summary>
          <blockquote dir="auto" className="passage-words">
            {words}
          </blockquote>
        </details>
      )}
      {words === "" && now === null && (
        <p className="quiet">There is no transcript of this part, so no words are kept.</p>
      )}
      {now !== null && (
        <Notice tone="info">
          {words === "" ? (
            <p>There is a transcript of this part now.</p>
          ) : (
            <>
              <p>The transcript was corrected after this was copied. It says now:</p>
              <blockquote dir="auto" className="passage-words">
                {now}
              </blockquote>
            </>
          )}
          {update}
        </Notice>
      )}
      {error !== null && <p role="alert">{attachedMessage(error)}</p>}
      <Notes key={passage.id} {...props} />
    </div>
  );
}

function Notes({ passage, source, server, change }: Props) {
  const { id, note } = passage;
  const { user_key } = useMe();
  const { busy, error, run } = useAction();
  const field = useId();
  const [begun] = useState(() => keptNote(user_key, id));
  const [typed, setTyped] = useState(begun?.note ?? note);
  const [before, setBefore] = useState(begun?.before ?? note);
  /** What somebody else has made of it meanwhile. */
  const [other, setOther] = useState<string | null>(null);
  const latest = useRef(typed);
  const isHere = useRef(true);
  useEffect(() => {
    isHere.current = true;
    return () => {
      isHere.current = false;
    };
  }, []);
  // Another note, such as from another window, while nothing is typed here.
  const [known, setKnown] = useState(note);
  if (known !== note) {
    setKnown(note);
    if (typed === before) {
      setTyped(note);
      setBefore(note);
    }
  }
  useEffect(() => {
    latest.current = typed;
  });

  const type = (now: string) => {
    latest.current = now;
    setTyped(now);
    keepNote(user_key, id, now === before ? null : { before, note: now });
  };
  const save = () =>
    run(async () => {
      try {
        const saved = await server.putNote(id, before, typed);
        // What was typed on meanwhile, here or where this is open again.
        const rest = isHere.current ? latest.current : (keptNote(user_key, id)?.note ?? typed);
        const isAll = rest === typed;
        keepNote(user_key, id, isAll ? null : { before: saved.note, note: rest });
        setBefore(saved.note);
        if (isAll) setTyped(saved.note);
        setKnown(saved.note);
        setOther(null);
        change(id, { note: saved.note });
      } catch (cause) {
        if (!(cause instanceof ApiError && cause.code === "note_changed")) throw cause;
        const now = (await server.passages(source)).find((one) => one.id === id);
        if (now === undefined) throw cause;
        // Whoever has left has not seen it. Then it is asked again once they are back.
        if (!isHere.current) return;
        // Whoever saves again has seen it.
        setOther(now.note);
        setBefore(now.note);
        keepNote(user_key, id, { before: now.note, note: latest.current });
      }
    });
  const isChanged = typed !== before;
  return (
    <form
      className="passage-notes"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="field">
        <label htmlFor={field}>Your notes</label>
        <textarea
          id={field}
          dir="auto"
          rows={3}
          maxLength={MOST_LETTERS}
          aria-describedby={`${field}-who`}
          value={typed}
          onChange={(event) => {
            type(event.target.value);
          }}
        />
        <p id={`${field}-who`} className="quiet">
          Only admins and contributors see them. They are never printed.
        </p>
      </div>
      {other !== null && (
        <Notice tone="attention">
          <p>
            Somebody changed these notes meanwhile. They say now what is below. What you typed is
            still in the field, and takes its place if you save.
          </p>
          <p dir="auto" className="passage-words">
            {other === "" ? "(nothing)" : other}
          </p>
        </Notice>
      )}
      {error !== null && <p role="alert">{attachedMessage(error)}</p>}
      {(isChanged || busy) && (
        <div className="actions">
          <Button type="submit" busy={busy}>
            Save the notes
          </Button>
          <Button
            busy={busy}
            onClick={() => {
              keepNote(user_key, id, null);
              setTyped(before);
              setOther(null);
            }}
          >
            Undo the changes
          </Button>
        </div>
      )}
    </form>
  );
}
