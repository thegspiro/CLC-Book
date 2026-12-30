/** Tagging on the page for writing: the dialog, the details of the tags at the cursor, and the
 * subheadings that were used before. */

import type { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { useMemo, useState, type ReactNode } from "react";
import { apiFor } from "../../api";
import { useSubjects } from "../../subjects/SubjectsProvider";
import { useOnce } from "../../useOnce";
import type { Place } from "../reading";
import { notesOf } from "../notes/numbers";
import { changeTag, isStill, removeTag, tagWords, targetOf, type Target } from "./commands";
import { tagsOf, type TagPlace } from "./reading";
import { CHANGED, TagDialog, TOO_MANY } from "./TagDialog";
import { nameOf, TagPanel } from "./TagPanel";
import type { TagAttrs } from "./shape";

/** The place cannot be known any more, so nothing is tagged. */
const ELSEWHERE =
  "This text was opened in another place, or again here, so nothing was tagged. Press Cancel, and Continue here if that is shown. Then select the words, and tag them again.";

interface PieceTags {
  piece_id: number;
  tags: TagAttrs[];
}

/** What the tags of the whole book say, asked for once when it is first of use. */
function useBookTags(userKey: string, isWanted: boolean): PieceTags[] {
  const [pieces, setPieces] = useState<PieceTags[]>([]);
  useOnce(async () => {
    try {
      setPieces((await apiFor(userKey).get<{ pieces: PieceTags[] }>("/tags")).pieces);
    } catch {
      // Without them only the subheadings of this text are offered.
    }
  }, isWanted);
  return pieces;
}

interface About {
  userKey: string;
  piece: number;
  editor: Editor | null;
  editable: boolean;
  /** The text as the page tells of it now. */
  text: Node | null;
  place: Place;
  /** To where a tag is. */
  onGo: (id: string) => void;
  /** Something was changed that the page is to show at once. */
  onChanged: () => void;
  /** The keys are to go to the text. */
  onLeave: () => void;
}

interface Begun {
  editor: Editor;
  words: string;
  /** Null if another record is chosen for a tag that is there. */
  target: Target | null;
  tag: string | null;
}

export function useTags(about: About) {
  const { userKey, piece, editor, editable, text, place, onGo, onChanged, onLeave } = about;
  const [begun, setBegun] = useState<Begun | null>(null);
  const all = useMemo(() => (text === null ? [] : tagsOf(text)), [text]);
  // Those in a footnote too, when the cursor is right after it.
  const here = all.filter(
    ({ id, note_id }) => place.tags.includes(id) || (note_id !== null && note_id === place.note),
  );
  const { subjects, endOf, error } = useSubjects(here.length > 0);
  const book = useBookTags(userKey, here.length > 0 && editable);
  const numbers = useMemo(
    () =>
      new Map(text === null ? [] : notesOf(text).map(({ attrs, number }) => [attrs.id, number])),
    [text],
  );
  /** Also of one that is not read yet, or is not there. */
  const endId = (id: number) => endOf(id)?.id ?? id;

  const begin = () => {
    if (editor === null || !editable) return;
    const target = targetOf(editor.state);
    if (target !== null) setBegun({ editor, target, words: target.words, tag: null });
  };
  const close = () => {
    setBegun(null);
  };
  const subsOf = (tag: TagPlace): string[] => {
    const elsewhere = book.filter(({ piece_id }) => piece_id !== piece);
    const subs = [...all, ...elsewhere.flatMap(({ tags }) => tags)]
      .filter(({ subject_id, sub }) => sub !== "" && endId(subject_id) === endId(tag.subject_id))
      .map(({ sub }) => sub);
    return [...new Set(subs)].sort((a, b) => a.localeCompare(b));
  };

  const panel: ReactNode = here.length > 0 && editor !== null && (
    <div className="about">
      {here.map((tag) => (
        <TagPanel
          key={tag.id}
          {...{ tag, editable, onGo }}
          subject={endOf(tag.subject_id)}
          isKnown={subjects !== null || error !== null}
          subs={subsOf(tag)}
          others={all
            .filter((one) => one.id !== tag.id && endId(one.subject_id) === endId(tag.subject_id))
            .map((one) => ({ tag: one, note: numbers.get(one.note_id ?? "") ?? null }))}
          onChange={(id, to, visit) => {
            const isDone = editor.isEditable && changeTag(editor, id, to, visit);
            if (visit === undefined) onChanged();
            return isDone;
          }}
          onAnother={({ id, excerpt }) => {
            setBegun({ editor, target: null, words: excerpt, tag: id });
          }}
          onRemove={(id) => {
            if (editor.isEditable) removeTag(editor, id);
            onChanged();
            onLeave();
          }}
        />
      ))}
    </div>
  );

  const dialog: ReactNode = begun !== null && (
    <TagDialog
      title={begun.tag === null ? "Tag a person, place, or thing" : "Another person or place"}
      words={begun.words}
      onClose={close}
      onPick={({ id }) => {
        const { editor: at, target, tag } = begun;
        if (at !== editor || at.isDestroyed || !at.isEditable) return ELSEWHERE;
        if (target !== null && !isStill(at.state, target)) return CHANGED;
        const isDone =
          tag === null ? tagWords(at, target, id) !== null : changeTag(at, tag, { subject_id: id });
        if (!isDone) return tag === null ? TOO_MANY : ELSEWHERE;
        close();
        onChanged();
        return null;
      }}
    />
  );

  return {
    here,
    begin,
    /** False if there are none. */
    panel,
    dialog,
    title: here.length === 1 ? "Tag" : "Tags here",
    /** What a screen reader hears when the cursor comes to them. */
    said:
      subjects === null
        ? ""
        : here.map((tag) => `Tagged: ${nameOf(endOf(tag.subject_id))}.`).join(" "),
  };
}
