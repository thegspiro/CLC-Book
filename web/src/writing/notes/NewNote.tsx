/** The details of a footnote in one's own words, from before there is a word in it. */

import type { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { useEffect, useRef, useState } from "react";
import { isInWord } from "../../held";
import type { Stored } from "../sent";
import { changeNote, insertFootnote, removeNote } from "./commands";
import { FULL, GONE, noteIn } from "./NotePanel";
import { NoteWords, type Words } from "./NoteWords";
import type { NewPlace } from "./useNewNote";

interface Props {
  editor: Editor;
  editable: boolean;
  text: Node | null;
  /** Null for as long as nothing is written. No empty footnote is ever in the text, or saved. */
  id: string | null;
  onId: (id: string | null) => void;
  /** Where it goes. */
  place: NewPlace;
  /** Escape was pressed: the keys are to go to the text. */
  onLeave: () => void;
}

export function NewNote({ editor, editable, text, id, onId, place, onLeave }: Props) {
  const [problem, setProblem] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const latest = useRef(id);
  useEffect(() => {
    latest.current = id;
  });
  useEffect(() => {
    if (latest.current === null)
      panel.current?.querySelector<HTMLElement>("[role=textbox]")?.focus();
  }, []);

  const write = (words: Words, visit: number): Stored => {
    // It may have been undone since, as a whole. What is written then is another one.
    const id = noteIn(editor.state.doc, latest.current) === null ? null : latest.current;
    const isNone = words.every(({ text }) => text.trim() === "");
    const parts = [{ type: "words" as const, content: words }];
    const to = (id: string | null) => {
      latest.current = id;
      onId(id);
    };
    let isDone = editor.isEditable && editable;
    if (isDone && isNone) {
      if (id !== null) removeNote(editor, id, visit);
      to(null);
    } else if (isDone && id === null) {
      const made = insertFootnote(editor, parts, { visit, at: place.bookmark });
      isDone = made !== null;
      if (made !== null) to(made);
    } else if (isDone && id !== null) isDone = changeNote(editor, id, { parts }, visit);
    const isGone = !editor.isEditable || !editable;
    setProblem(isDone ? null : isGone ? GONE : FULL);
    return isDone || (isGone && "later");
  };

  const [part] = noteIn(text, id)?.footnote?.parts ?? [];
  return (
    <div
      ref={panel}
      className="about note-panel"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || isInWord(event.nativeEvent)) return;
        event.preventDefault(); // or a sheet around it would close as well
        event.stopPropagation();
        onLeave();
      }}
    >
      <NoteWords
        isNew
        label="Words of the footnote"
        value={part?.type === "words" ? part.content : []}
        editable={editable}
        onChange={write}
      />
      <p className="quiet">
        {id === null
          ? "The footnote is in the text as soon as you write something here."
          : "Escape leads back to the text."}
      </p>
      {problem !== null && (
        <p role="alert" className="field-error">
          {problem}
        </p>
      )}
    </div>
  );
}
