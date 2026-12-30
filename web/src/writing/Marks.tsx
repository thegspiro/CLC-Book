/** The private marks beside the page: the list under the chapters, and the note of each. */

import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import type { BookKind, BookMarks, BookPlace, SuggestedIn } from "./bookMarks";
import { kinds, type PrivateKind } from "./kinds";
import type { MarkPlace } from "./marking";
import { MARK_NOTE_LENGTH } from "./notes";
import { NoteField } from "./NoteField";
import type { Stored } from "./sent";
import type { View } from "./views";
import { count, counted } from "./words";

export const MarkIcon = ({ kind }: { kind: BookKind }) => (
  <span className={`mark-icon mark-icon-${kind}`}>
    <Icon name={kind === "needed" ? "needed" : kinds[kind].icon} />
  </span>
);

/** Which kinds a view shows. */
export const seenIn = (view: View): readonly PrivateKind[] =>
  view === "editing" ? ["like", "reEdit", "comeBack"] : ["comeBack"];

/** What the panel of a mark is called. */
export const titleOf = ({ kind, on }: MarkPlace) =>
  on === "place" ? "Come back here" : kinds[kind].name;

/** What a screen reader hears when the cursor comes to them. */
export const spoken = (marks: MarkPlace[]) =>
  marks
    .map((mark) => {
      const all = mark.on === "section" ? ": the whole section" : "";
      return `${titleOf(mark)}${all}. ${mark.note}`.trim();
    })
    .join(" ");

interface Actions {
  editable: boolean;
  onNote: (id: string, words: string, visit: number) => Stored;
  onRemove: (id: string) => void;
  /** Back to the text. */
  onLeave: () => void;
}

function MarkNote({
  mark,
  editable,
  onNote,
  onRemove,
  onLeave,
  label,
}: Actions & {
  mark: MarkPlace;
  label: string;
}) {
  const { id, kind, note } = mark;
  return (
    <>
      <NoteField
        {...{ label, editable }}
        value={note}
        rows={4}
        limit={MARK_NOTE_LENGTH}
        mark={id}
        onChange={(words, visit) => onNote(id, words, visit)}
        onLeave={onLeave}
      />
      {editable && (
        <div>
          <Button
            onClick={() => {
              onRemove(id);
            }}
          >
            {kind === "comeBack" ? "Finished" : "Remove mark"}
          </Button>
        </div>
      )}
    </>
  );
}

const PRIVATE = "Reviewers and guests do not see this, and it never prints.";

/** What the panel says when the cursor is at marks. Each has its own note. */
export function MarkPanel(
  props: Actions & {
    marks: MarkPlace[];
    /** Of the section they are in, or the piece. */
    title: string;
  },
) {
  const { marks, title, ...actions } = props;
  return (
    <div className="about">
      <h3 className="about-title" dir="auto">
        {title}
      </h3>
      {marks.map((mark) => (
        <section key={mark.id} className="about-mark">
          {marks.length > 1 && (
            <h3>
              <MarkIcon kind={mark.kind} />
              {titleOf(mark)}
            </h3>
          )}
          <p className="quiet">{kinds[mark.kind].means}</p>
          <MarkNote mark={mark} label={kinds[mark.kind].note} {...actions} />
        </section>
      ))}
      <p className="quiet">{PRIVATE}</p>
    </div>
  );
}

/** In the panel of a section or topic: marks for all of it. */
export function SectionMarks(
  props: Actions & {
    marks: MarkPlace[];
    seen: readonly PrivateKind[];
    onMark: (kind: PrivateKind) => void;
  },
) {
  const { marks, seen, onMark, ...actions } = props;
  const { editable } = actions;
  return (
    <div className="about-marks">
      <div role="group" aria-label="Mark the whole section" className="about-kinds">
        <p aria-hidden="true">Mark all of it</p>
        {seen.map((kind) => (
          <button
            key={kind}
            type="button"
            className="tool tool-mark"
            aria-pressed={marks.some((one) => one.kind === kind)}
            aria-disabled={!editable || undefined}
            onClick={() => {
              if (editable) onMark(kind);
            }}
          >
            <MarkIcon kind={kind} />
            {kinds[kind].name}
          </button>
        ))}
      </div>
      {marks
        .filter(({ kind }) => seen.includes(kind))
        .map((mark) => {
          const { name, note } = kinds[mark.kind];
          const label = `${name}: ${note.charAt(0).toLowerCase()}${note.slice(1)}`;
          return <MarkNote key={mark.id} {...{ mark, label }} {...actions} />;
        })}
      <p className="quiet">{PRIVATE}</p>
    </div>
  );
}

/** The note of one mark over the page, where the panel is not beside it. */
export function MarkStrip({ mark, ...actions }: Actions & { mark: MarkPlace }) {
  const title = titleOf(mark);
  return (
    <section
      aria-label={title}
      className="mark-strip"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        actions.onLeave();
      }}
    >
      <div className="dialog-head">
        <h2>
          <MarkIcon kind={mark.kind} />
          {title}
        </h2>
        <button type="button" className="tool" aria-label="Close" onClick={actions.onLeave}>
          <Icon name="close" />
        </button>
      </div>
      <MarkNote mark={mark} label={kinds[mark.kind].note} {...actions} />
      <p className="quiet">{PRIVATE}</p>
    </section>
  );
}

/** More than these are shown when they are asked for. */
const FEW = 12;

/** The marks at the cursor, in the piece that is open. One may be in another piece too. */
interface Now {
  piece: number;
  marks: ReadonlySet<string>;
}

function Places({ places, now }: { places: BookPlace[]; now: Now }) {
  const [all, setAll] = useState(false);
  const shown = all ? places : places.slice(0, FEW);
  return (
    <>
      <ul className="places-marked">
        {shown.map(({ id, piece_id, kind, title, where, note, excerpt }) => (
          <li key={`${piece_id} ${id}`}>
            <Link
              to={`/write/${piece_id}#${id}`}
              className="place-marked"
              aria-current={now.piece === piece_id && now.marks.has(id) ? "location" : undefined}
            >
              <MarkIcon kind={kind} />
              <span dir="auto">
                <b>{title}</b>
                <span className="place-words">{note === "" ? excerpt : note}</span>
                {where !== null && <span className="place-words">{where}</span>}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {places.length > shown.length && (
        <button
          type="button"
          className="tool tool-words"
          onClick={() => {
            setAll(true);
          }}
        >
          {`Show all ${count(places.length)}`}
        </button>
      )}
    </>
  );
}

/** The chapters that have suggested changes, each with how many. */
const SuggestedPlaces = ({ all, piece }: { all: SuggestedIn[]; piece: number }) => (
  <ul className="places-marked">
    {all.map(({ piece_id, title, count: own }) => (
      <li key={piece_id}>
        <Link
          to={`/write/${piece_id}`}
          className="place-marked"
          aria-current={piece_id === piece ? "page" : undefined}
        >
          <b dir="auto">{title}</b>
          <span className="marks-count">{count(own)}</span>
        </Link>
      </li>
    ))}
  </ul>
);

const nameOf = (kind: BookKind) =>
  kind === "needed" ? "Source needed" : kind === "comeBack" ? "Come back to" : kinds[kind].name;

/**
 * Under the chapters: what to come back to, and in Editing all three kinds with their counts, and
 * the claims that need a source. Suggested changes are there for whoever can decide on them.
 */
export function MarkList(props: { book: BookMarks; editing: boolean; decides: boolean; now: Now }) {
  const { book, editing, decides, now } = props;
  const { places, counts, suggested, state, again } = book;
  const [open, setOpen] = useState<BookKind | "suggested" | null>(null);
  const of = (kind: BookKind) => places.filter((one) => one.kind === kind);
  let body: ReactNode;
  if (editing)
    body = (["reEdit", "comeBack", "like", "needed", "suggested"] as const)
      .filter((kind) => kind !== "suggested" || decides)
      .map((kind) => {
        const isSuggested = kind === "suggested";
        const all = isSuggested ? suggested.reduce((sum, one) => sum + one.count, 0) : counts[kind];
        const isKnown = state === "done" || kind === "comeBack";
        return (
          <div key={kind}>
            <button
              type="button"
              className="marks-kind"
              aria-expanded={open === kind}
              onClick={() => {
                setOpen(open === kind ? null : kind);
              }}
            >
              {isSuggested ? (
                <span className="mark-icon mark-icon-suggested">
                  <Icon name="suggested" />
                </span>
              ) : (
                <MarkIcon kind={kind} />
              )}
              <span>{isSuggested ? "Suggested changes" : nameOf(kind)}</span>
              <span className="marks-count">{isKnown ? count(all) : "…"}</span>
            </button>
            {open === kind && isSuggested && all > 0 && (
              <SuggestedPlaces all={suggested} piece={now.piece} />
            )}
            {open === kind && !isSuggested && of(kind).length > 0 && (
              <Places places={of(kind)} now={now} />
            )}
            {open === kind && all === 0 && state === "done" && (
              <p className="quiet marks-none">None yet</p>
            )}
          </div>
        );
      });
  else if (counts.comeBack === 0) return null;
  else body = <Places places={of("comeBack")} now={now} />;
  return (
    <section
      aria-label={editing ? "Your marks" : "Come back to"}
      className="marks-list"
      aria-busy={state === "reading" || undefined}
    >
      <h3>{editing ? "Your marks" : "Come back to"}</h3>
      {body}
      {state === "reading" && !editing && counts.comeBack > of("comeBack").length && (
        <p className="quiet marks-none">
          {`Looking up ${counted(counts.comeBack - of("comeBack").length, "more place")}`}
        </p>
      )}
      {state === "failed" && (
        <div className="marks-none">
          <p className="quiet">Marks in other chapters could not be read.</p>
          <Button onClick={again}>Try again</Button>
        </div>
      )}
    </section>
  );
}
