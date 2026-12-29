/** A footnote in one's own words that is being begun: where it goes, and for how long. */

import type { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import type { SelectionBookmark, Transaction } from "@tiptap/pm/state";
import { useEffect, useState, type ReactNode } from "react";
import { NewNote } from "./NewNote";
import { noteIn } from "./NotePanel";

/** Where the cursor was, wherever that is by now. */
export interface NewPlace {
  bookmark: SelectionBookmark | null;
}

interface Begun {
  editor: Editor;
  place: NewPlace;
  /** Null for as long as nothing is written. */
  id: string | null;
}

interface About {
  editor: Editor | null;
  editable: boolean;
  /** The text as the page tells of it now. */
  text: Node | null;
  /** Whether the details can be seen, which it is written in. */
  isShown: boolean;
  /** Escape was pressed. */
  onLeave: () => void;
}

export function useNewNote({ editor, editable, text, isShown, onLeave }: About) {
  const [begun, setBegun] = useState<Begun | null>(null);
  // In a text that was read again no one knows where it would go, unless it is there already.
  const isHere =
    begun !== null &&
    (begun.editor === editor || (editor !== null && noteIn(text, begun.id) !== null));
  // Whoever cannot see it is not writing it any more. What was written is in the text.
  const isOver = begun !== null && !(isHere && isShown);
  if (isOver) setBegun(null);
  const now = isOver ? null : begun;
  const place = now?.place;
  useEffect(() => {
    if (editor === null || place === undefined) return;
    const follow = ({ transaction }: { transaction: Transaction }) => {
      place.bookmark = place.bookmark?.map(transaction.mapping) ?? null;
    };
    // The keys are in the text again, and what they are for is where they are now.
    const end = () => {
      setBegun(null);
    };
    editor.on("transaction", follow);
    editor.on("focus", end);
    return () => {
      editor.off("transaction", follow);
      editor.off("focus", end);
    };
  }, [editor, place]);

  let panel: ReactNode = null;
  if (now !== null && editor !== null)
    panel = (
      <NewNote
        {...{ editor, editable, text, onLeave }}
        id={now.id}
        place={now.place}
        onId={(id) => {
          setBegun({ ...now, id });
        }}
      />
    );
  return {
    /** Null if none is being begun. */
    panel,
    title: noteIn(text, now?.id ?? null)?.title ?? "Explanatory note",
    /** Where the cursor is. */
    begin: () => {
      if (editor === null) return;
      const place = { bookmark: editor.state.selection.getBookmark() };
      setBegun({ editor, place, id: null });
    },
    end: () => {
      setBegun(null);
    },
  };
}
