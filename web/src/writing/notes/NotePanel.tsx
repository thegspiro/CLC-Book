/** The details of a footnote, or of a source that is still needed, beside the text. */

import type { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { isInWord } from "../../held";
import { Runs } from "../../sources/Runs";
import type { Source } from "../../sources/types";
import { titleOf } from "../../sources/words";
import { Button, ButtonLink } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { Icon } from "../../ui/Icon";
import { NoteField } from "../NoteField";
import type { Stored } from "../sent";
import { claimAt } from "./claim";
import { changeNote, removeNote } from "./commands";
import { Hear } from "./Hear";
import { InItsText } from "./InItsText";
import { NeededPanel } from "./NeededPanel";
import { NoteWords, type Words } from "./NoteWords";
import { allNotes, notesOf } from "./numbers";
import { PlaceField } from "./PlaceField";
import { BESIDE_LENGTH, type FootnoteAttrs, type NeededAttrs, type Part } from "./shape";
import { aboutSource, SourcePicker } from "./SourcePicker";
import type { Notes } from "./useNotes";

type SourceIn = Extract<Part, { type: "source" }>;

/** A note as it is in a text, or null if it is not there. */
export function noteIn(doc: Node | null, id: string | null) {
  if (doc === null || id === null) return null;
  const found = allNotes(doc).find(({ node }) => node.attrs.id === id);
  if (found === undefined) return null;
  const { node, pos } = found;
  if (node.type.name === "sourceNeeded")
    return { pos, title: "Source needed", needed: node.attrs as NeededAttrs, footnote: null };
  const footnote = node.attrs as FootnoteAttrs;
  const number = notesOf(doc).find((one) => one.pos === pos)?.number ?? 0;
  return { pos, title: `Footnote ${number}`, number, needed: null, footnote };
}

interface Props {
  editor: Editor;
  editable: boolean;
  /** The text as the page tells of it now, which is a moment after the last key. */
  text: Node;
  id: string;
  notes: Notes;
  /** Something was changed that the page is to show at once. */
  onChanged: () => void;
  /** It is gone. */
  onRemoved: () => void;
  /** Back to the text. */
  onLeave: () => void;
}

const MOST_PARTS = 20;

const FIELDS = "input, textarea, [role=textbox]";
/** The field the cursor was in when the details of a note went, for those that take their place. */
let hadCursor: { id: string; field: number } | null = null;

/** Give another note another key. */
export function NotePanel(props: Props) {
  const { editor, editable, text, id, notes, onChanged, onRemoved, onLeave } = props;
  const [problem, setProblem] = useState<string | null>(null);
  /** Which part gets another source, or where a new one comes, while one is being chosen. */
  const [choosing, setChoosing] = useState<number | null>(null);
  /** Where words are added that are in the text only once there are some. */
  const [adding, setAdding] = useState<number | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  // When the text is read again they are made anew, and the next key belongs in the same field. In
  // the text it would print what is meant only for the person.
  useLayoutEffect(() => {
    const element = panel.current;
    const fields = () => [...(element?.querySelectorAll<HTMLElement>(FIELDS) ?? [])];
    if (hadCursor?.id === id) fields()[hadCursor.field]?.focus();
    hadCursor = null;
    return () => {
      const field = fields().findIndex((one) => one === document.activeElement);
      if (field === -1) return;
      hadCursor = { id, field };
      setTimeout(() => (hadCursor = null));
    };
  }, [id]);
  // Where the focus goes after a change, as what had it may be gone.
  const [wanted, setWanted] = useState<string | null>(null);
  useEffect(() => {
    if (wanted === null) return;
    const field = panel.current?.querySelector<HTMLElement>(wanted);
    (field ?? panel.current?.querySelector<HTMLElement>("input, textarea, button"))?.focus();
    setWanted(null);
  }, [wanted]);

  /** One for each part, which goes with it when it is moved, and with all that its fields know. */
  const [keys, setKeys] = useState<readonly number[]>([]);
  const nextKey = (all: readonly number[]) => Math.max(-1, ...all) + 1;
  const note = noteIn(text, id);
  if (note === null) return null;

  /** The text may be ahead of what the panel shows, so what is there now is what is changed. */
  const change = (make: (parts: Part[]) => Part[], visit?: number): Stored => {
    const now = noteIn(editor.state.doc, id);
    const parts = make([...(now?.footnote?.parts ?? [])]);
    const isDone = editor.isEditable && now !== null && changeNote(editor, id, { parts }, visit);
    const isGone = now === null || !editor.isEditable;
    setProblem(isDone ? null : isGone ? GONE : FULL);
    if (visit === undefined) onChanged();
    return isDone || (isGone && "later");
  };
  const put = (at: number, part: Part | null, visit?: number) =>
    change((parts) => parts.toSpliced(at, 1, ...(part === null ? [] : [part])), visit);
  /** Of a source, only what is new. What else is in it may have changed since it was drawn. */
  const putIn = (at: number, more: Partial<SourceIn>, visit?: number) =>
    change(
      (parts) =>
        parts.map((one, index) =>
          index === at && one.type === "source" ? { ...one, ...more } : one,
        ),
      visit,
    );
  const remove = () => {
    removeNote(editor, id);
    onChanged();
    onRemoved();
  };

  const parts = note.footnote?.parts ?? [];
  const chosen = choosing === null ? undefined : parts[choosing];
  const chooser = choosing !== null && (
    <Dialog
      title={
        note.needed !== null
          ? "Choose source"
          : chosen === undefined
            ? "Add a source"
            : "Change source"
      }
      onClose={() => {
        setChoosing(null);
      }}
    >
      {note.needed !== null && note.needed.note !== "" && (
        <p className="note-suspected">
          Your note, which goes when there is a source: <q dir="auto">{note.needed.note}</q>
        </p>
      )}
      <SourcePicker
        locator={chosen?.type === "source" ? chosen.locator : null}
        done="Put it in the footnote"
        onCancel={() => {
          setChoosing(null);
        }}
        onDone={(picked) => {
          const beside = { prefix: "", suffix: "" };
          setChoosing(null);
          setAdding(null);
          change((parts) => {
            const now = parts[choosing];
            const before = now?.type === "source" ? now : { type: "source" as const, ...beside };
            return parts.toSpliced(choosing, 1, { ...before, ...picked });
          });
          setWanted(`[data-part="${choosing}"] input`);
        }}
      />
    </Dialog>
  );

  let body;
  if (note.needed !== null) {
    body = (
      <NeededPanel
        claim={claimAt(text, note.pos)}
        note={note.needed.note}
        editable={editable}
        onNote={(words, visit) => {
          const isDone = editor.isEditable && changeNote(editor, id, { note: words }, visit);
          setProblem(isDone ? null : GONE);
          return isDone || "later";
        }}
        onChoose={() => {
          onChanged(); // the last letters of the note, which is shown there
          setChoosing(0);
        }}
        onRemove={remove}
      />
    );
  } else {
    const isAdding = adding === parts.length;
    const shown: Part[] = isAdding ? [...parts, { type: "words", content: [] }] : parts;
    if (keys.length !== shown.length) {
      const all = keys.slice(0, shown.length);
      while (all.length < shown.length) all.push(nextKey([...keys, ...all]));
      setKeys(all);
    }
    const line = notes.lines.find((one) => one.id === id);
    const hasRoom = parts.length < MOST_PARTS;
    const tools = (at: number) => (
      <PartTools
        {...{ at, isLast: at >= parts.length - 1, isNew: at >= parts.length }}
        onMove={(to) => {
          setAdding(null);
          const isDone = change((parts) => {
            const [part] = parts.splice(at, 1);
            return part === undefined ? parts : parts.toSpliced(to, 0, part);
          });
          if (isDone === true)
            setKeys(keys.toSpliced(at, 1).toSpliced(to, 0, keys[at] ?? nextKey(keys)));
          // The same button again, unless it cannot go further that way.
          const isEnd = to === (to < at ? 0 : parts.length - 1);
          const way = to < at === isEnd ? "down" : "up";
          setWanted(`[data-part="${to}"] [data-move="${way}"]`);
        }}
        onTakeOut={() => {
          setAdding(null);
          if (at >= parts.length || put(at, null) === true) setKeys(keys.toSpliced(at, 1));
          setWanted(`[data-part="${Math.max(0, at - 1)}"] :is(input, [role=textbox])`);
        }}
      />
    );
    const several = shown.length > 1;
    const printed = line !== undefined && (
      <div className="note-printed">
        <h3>How it will print</h3>
        <p className="source-print" dir="auto">
          {`${line.number}. `}
          <Runs runs={line.runs} />
        </p>
        {notes.wait === "failed" && (
          <p className="quiet">Only in plain words, as the rest did not load.</p>
        )}
      </div>
    );
    const views = shown.map((part, at) => {
      const view =
        part.type === "words" ? (
          <>
            {several && <h3 className="note-part-title">Your words</h3>}
            <NoteWords
              label={several ? `Words of the footnote, part ${at + 1}` : "Words of the footnote"}
              value={part.content}
              editable={editable}
              isNew={at === adding}
              onChange={(content: Words, visit) => {
                // The one that is new is taken out again when nothing is left in it.
                const isNone = content.every(({ text }) => text.trim() === "");
                const count = noteIn(editor.state.doc, id)?.footnote?.parts.length ?? 0;
                if (!isNone) return put(at, { type: "words", content }, visit);
                return at >= count || put(at, null, visit);
              }}
            />
          </>
        ) : (
          <SourcePart
            {...{ part, editable }}
            sources={notes.sources}
            onChange={(more, visit) => putIn(at, more, visit)}
            onChoose={() => {
              setChoosing(at);
            }}
          >
            {!several && printed}
          </SourcePart>
        );
      return (
        <li key={keys[at]} role={several ? undefined : "none"}>
          <div
            role={several ? "group" : undefined}
            aria-label={several ? `Part ${at + 1}` : undefined}
            data-part={at}
            className="note-part"
          >
            {view}
            {several && editable && tools(at)}
          </div>
        </li>
      );
    });
    body = (
      <>
        {note.footnote.unsure && (
          <div className="note-unsure-said">
            <p>
              <b>Not checked yet.</b> It was made from what stood in your Word file. See whether it
              is what you meant.
            </p>
            {editable && (
              <Button
                onClick={() => {
                  const isDone = editor.isEditable && changeNote(editor, id, { unsure: false });
                  setProblem(isDone ? null : GONE);
                  onChanged();
                  setWanted("input, [role=textbox]");
                }}
              >
                This is right
              </Button>
            )}
          </div>
        )}
        {/* One is no list, but it stays what it is when another comes, with all its fields know. */}
        <ol role={several ? undefined : "none"} className="note-parts">
          {views}
        </ol>
        {(several || parts[0]?.type === "words") && printed}
        {editable && (
          <div className="note-actions">
            {hasRoom && (
              <>
                <button
                  type="button"
                  className="tool tool-words"
                  onClick={() => {
                    setChoosing(parts.length);
                  }}
                >
                  Add a source
                </button>
                <button
                  type="button"
                  className="tool tool-words"
                  aria-disabled={isAdding || undefined}
                  onClick={() => {
                    if (isAdding) return;
                    setAdding(parts.length);
                    setWanted(`[data-part="${parts.length}"] [role=textbox]`);
                  }}
                >
                  Add words
                </button>
              </>
            )}
            <Button onClick={remove}>Remove footnote</Button>
          </div>
        )}
      </>
    );
  }

  return (
    <div
      ref={panel}
      className="about note-panel"
      // A field that was left shows what is undone right after only if it was told of all before.
      onBlur={onChanged}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !(event.target instanceof Element)) return;
        if (isInWord(event.nativeEvent)) return;
        // In one that this opened it closes only that.
        const over = event.target.closest("dialog");
        if (over !== null && !over.contains(panel.current)) return;
        event.preventDefault(); // or the text would still be behind a sheet
        event.stopPropagation();
        onLeave();
      }}
    >
      {body}
      {problem !== null && (
        <p role="alert" className="field-error">
          {problem}
        </p>
      )}
      {chooser}
    </div>
  );
}

export const GONE =
  "This is not in the text any more, or the text is open in another place now. What you typed here last is not in it.";
export const FULL =
  "There is no room for all of this in one footnote, so what you typed or pasted last was not put in. What is there stays as it was.";

function PartTools(props: {
  at: number;
  isLast: boolean;
  /** It is not in the text yet, so it cannot be moved in it. */
  isNew: boolean;
  onMove: (to: number) => void;
  onTakeOut: () => void;
}) {
  const { at, isLast, isNew, onMove, onTakeOut } = props;
  const name = `part ${at + 1}`;
  return (
    <div className="note-part-tools">
      {at > 0 && !isNew && (
        <button
          type="button"
          className="tool"
          data-move="up"
          aria-label={`Move ${name} up`}
          onClick={() => {
            onMove(at - 1);
          }}
        >
          <Icon name="up" />
        </button>
      )}
      {!isLast && (
        <button
          type="button"
          className="tool"
          data-move="down"
          aria-label={`Move ${name} down`}
          onClick={() => {
            onMove(at + 1);
          }}
        >
          <Icon name="down" />
        </button>
      )}
      <button
        type="button"
        className="tool tool-words"
        aria-label={`Take out ${name}`}
        onClick={onTakeOut}
      >
        Take out
      </button>
    </div>
  );
}

function SourcePart(props: {
  part: SourceIn;
  sources: Source[] | null;
  editable: boolean;
  onChange: (more: Partial<SourceIn>, visit?: number) => Stored;
  onChoose: () => void;
  children: ReactNode;
}) {
  const { part, sources, editable, onChange, onChoose, children } = props;
  const { source_id, locator, prefix, suffix } = part;
  const [opens, setOpens] = useState(false);
  const source = sources?.find(({ id }) => id === source_id);
  const hasBeside = opens || prefix !== "" || suffix !== "";
  const beside = (label: string, field: "prefix" | "suffix", value: string) => (
    <NoteField
      {...{ label, value, editable, rows: 1, limit: BESIDE_LENGTH }}
      onChange={(words, visit) => onChange({ [field]: words }, visit)}
    />
  );
  return (
    <>
      <div>
        <h3 className="about-title" dir="auto">
          {source === undefined ? "A source" : titleOf(source)}
        </h3>
        {source !== undefined && (
          <p className="quiet" dir="auto">
            {aboutSource(source)}
          </p>
        )}
      </div>
      {source?.removed === true && (
        <p className="note-problem">
          This source was removed from your sources. The footnote still prints as before. Open it to
          put it back, or choose another.
        </p>
      )}
      {sources !== null && source === undefined && (
        <p className="note-problem">
          This source is not among your sources. The footnote prints “[source missing]” in its place
          until you choose another.
        </p>
      )}
      <PlaceField
        value={locator}
        editable={editable}
        onChange={(place, visit) => onChange({ locator: place }, visit)}
      />
      <Hear source={source_id} locator={locator} />
      {editable && (
        <InItsText
          key={source_id}
          source={source_id}
          onPlace={(place) => {
            onChange({ locator: place });
          }}
        />
      )}
      {hasBeside && (
        <>
          {beside("Words before it", "prefix", prefix)}
          {beside("Words after it", "suffix", suffix)}
        </>
      )}
      {children}
      <div className="note-actions">
        {editable && !hasBeside && (
          <button
            type="button"
            className="tool tool-words"
            onClick={() => {
              setOpens(true);
            }}
          >
            Words before or after it
          </button>
        )}
        {editable && <Button onClick={onChoose}>Change source</Button>}
        {source !== undefined && <ButtonLink to={`/sources/${source.id}`}>Open source</ButtonLink>}
      </div>
    </>
  );
}
