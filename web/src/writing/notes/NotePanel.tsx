/** The details of a footnote, or of a source that is still needed, beside the text. */

import type { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Runs } from "../../sources/Runs";
import type { Source } from "../../sources/types";
import { titleOf } from "../../sources/words";
import { Button, ButtonLink } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { Icon } from "../../ui/Icon";
import { NoteField } from "../NoteField";
import { claimAt } from "./claim";
import { changeNote, removeNote } from "./commands";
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

/** Give another note another key. */
export function NotePanel(props: Props) {
  const { editor, editable, text, id, notes, onChanged, onRemoved, onLeave } = props;
  const [problem, setProblem] = useState<string | null>(null);
  /** Which part gets another source, or where a new one comes, while one is being chosen. */
  const [choosing, setChoosing] = useState<number | null>(null);
  /** Where words are added that are in the text only once there are some. */
  const [adding, setAdding] = useState<number | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  // Where the focus goes after a change, as what had it may be gone.
  const [wanted, setWanted] = useState<string | null>(null);
  useEffect(() => {
    if (wanted === null) return;
    const field = panel.current?.querySelector<HTMLElement>(wanted);
    (field ?? panel.current?.querySelector<HTMLElement>("input, textarea, button"))?.focus();
    setWanted(null);
  }, [wanted]);

  const note = noteIn(text, id);
  if (note === null) return null;

  /** The text may be ahead of what the panel shows, so what is there now is what is changed. */
  const change = (make: (parts: Part[]) => Part[], visit?: number): boolean => {
    const now = noteIn(editor.state.doc, id);
    const parts = make([...(now?.footnote?.parts ?? [])]);
    const isDone = editor.isEditable && now !== null && changeNote(editor, id, { parts }, visit);
    setProblem(isDone ? null : now === null || !editor.isEditable ? GONE : FULL);
    if (visit === undefined) onChanged();
    return isDone;
  };
  const put = (at: number, part: Part | null, visit?: number) =>
    change((parts) => parts.toSpliced(at, 1, ...(part === null ? [] : [part])), visit);
  /** Of a source, only what is new. What else is in it may have changed since it was drawn. */
  const putIn = (at: number, more: Partial<SourceIn>, visit?: number) => {
    change(
      (parts) =>
        parts.map((one, index) =>
          index === at && one.type === "source" ? { ...one, ...more } : one,
        ),
      visit,
    );
  };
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
    const line = notes.lines.find((one) => one.id === id);
    const hasRoom = parts.length < MOST_PARTS;
    const tools = (at: number) => (
      <PartTools
        {...{ at, isLast: at >= parts.length - 1, isNew: at >= parts.length }}
        onMove={(to) => {
          setAdding(null);
          change((parts) => {
            const [part] = parts.splice(at, 1);
            return part === undefined ? parts : parts.toSpliced(to, 0, part);
          });
          // The same button again, unless it cannot go further that way.
          const isEnd = to === (to < at ? 0 : parts.length - 1);
          const way = to < at === isEnd ? "down" : "up";
          setWanted(`[data-part="${to}"] [data-move="${way}"]`);
        }}
        onTakeOut={() => {
          setAdding(null);
          if (at < parts.length) put(at, null);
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
                if (!isNone) put(at, { type: "words", content }, visit);
                else if (at < count) put(at, null, visit);
              }}
            />
          </>
        ) : (
          <SourcePart
            {...{ part, editable }}
            sources={notes.sources}
            onChange={(more, visit) => {
              putIn(at, more, visit);
            }}
            onChoose={() => {
              setChoosing(at);
            }}
          >
            {!several && printed}
          </SourcePart>
        );
      return several ? (
        <li key={at}>
          <div role="group" aria-label={`Part ${at + 1}`} data-part={at} className="note-part">
            {view}
            {editable && tools(at)}
          </div>
        </li>
      ) : (
        <div key={at} data-part={at} className="note-part">
          {view}
        </div>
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
        {several ? <ol className="note-parts">{views}</ol> : views}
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
        // There it closes what is over the page.
        if (event.target.closest("dialog") !== null) return;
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
  "There is no room for all of this in one footnote, so what you typed here last is not in it. Make it shorter.";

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
  onChange: (more: Partial<SourceIn>, visit?: number) => void;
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
      onChange={(words, visit) => {
        onChange({ [field]: words }, visit);
      }}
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
        onChange={(place, visit) => {
          onChange({ locator: place }, visit);
        }}
      />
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
