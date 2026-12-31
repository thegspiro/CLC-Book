import { Fragment, type ReactNode } from "react";
import { Icon } from "../ui/Icon";
import type { Block, Run } from "./types";

type Note = Run[];

/** Words that somebody commented on, from one place in the text to another: see comments/places.ts. */
export interface Mark {
  from: number;
  to: number;
  /** Stands after the words, and opens what was said about them. */
  button?: { id: string; label: string; onPress: () => void };
}

interface Props {
  blocks: readonly Block[];
  /** Keeps the footnotes of two texts on one page apart. */
  idPrefix: string;
  marks?: readonly Mark[];
}

/** The text of a shared part, with its footnotes in a list at the end. */
export function Blocks({ blocks, idPrefix, marks = [] }: Props) {
  // Filled while the text is drawn, which puts the footnotes in the order in which they stand.
  const notes: Note[] = [];
  const buttons = marks.filter(({ button }) => button).sort((one, other) => one.to - other.to);
  const text = drawBlocks(blocks, { notes, idPrefix, marks, buttons, at: 0, isFirst: true });
  return (
    <div className="reader-text">
      {text}
      {notes.length > 0 && (
        <section className="reader-notes" aria-labelledby={`${idPrefix}-notes`}>
          <h2 id={`${idPrefix}-notes`}>Footnotes</h2>
          <ol>
            {notes.map((runs, index) => (
              // It can have the focus, so that the Tab key goes on from here.
              <li key={index} id={noteId(idPrefix, index + 1)} tabIndex={-1}>
                <span>{index + 1}. </span>
                <span>{drawRuns(runs, null)}</span>
                <a href={`#${placeId(idPrefix, index + 1)}`} aria-label="Back to the text">
                  <Icon name="undo" />
                </a>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}

const noteId = (prefix: string, number: number) => `${prefix}-note-${number}`;
const placeId = (prefix: string, number: number) => `${prefix}-place-${number}`;

interface Drawing {
  notes: Note[];
  idPrefix: string;
  marks: readonly Mark[];
  /** Those with a button that is not drawn yet, in the order of where they end. */
  buttons: Mark[];
  /** How far the text is drawn, as the places of the marks are counted. */
  at: number;
  /** No line is drawn yet. */
  isFirst: boolean;
}

function drawBlocks(blocks: readonly Block[], drawing: Drawing): ReactNode {
  return blocks.map((block, index) => <Fragment key={index}>{drawBlock(block, drawing)}</Fragment>);
}

function drawBlock(block: Block, drawing: Drawing): ReactNode {
  switch (block.t) {
    case "p":
      return <p>{drawLine(block.runs, drawing)}</p>;
    case "h": {
      // The title of the part is the h1.
      const Heading = block.level === 1 ? "h2" : "h3";
      return <Heading>{drawLine(block.runs, drawing)}</Heading>;
    }
    case "quote":
      return <blockquote>{drawBlocks(block.blocks, drawing)}</blockquote>;
    case "list": {
      const List = block.ordered ? "ol" : "ul";
      return (
        <List>
          {block.items.map((item, index) => (
            <li key={index}>{drawBlocks(item, drawing)}</li>
          ))}
        </List>
      );
    }
    case "break":
      return <hr />;
    default:
      return null; // from a newer server than this page
  }
}

function drawLine(runs: readonly Run[], drawing: Drawing): ReactNode {
  if (!drawing.isFirst) drawing.at += 1; // the break between two lines
  drawing.isFirst = false;
  return drawRuns(runs, drawing);
}

/** Without a drawing it is the text of a footnote, which has none of its own. */
function drawRuns(runs: readonly Run[], drawing: Drawing | null): ReactNode {
  return runs.map((run, index) => (
    <Fragment key={index}>
      {drawRun(run, drawing, runs[index - 1]?.t === "note")}
      {/* The number of a footnote stays with its word, and the button comes after it. */}
      {drawing !== null && runs[index + 1]?.t !== "note" && drawButtons(drawing)}
    </Fragment>
  ));
}

/** Of all marks that end up to here and have not had theirs. */
function drawButtons(drawing: Drawing): ReactNode {
  const { buttons, at } = drawing;
  const later = buttons.findIndex(({ to }) => to > at);
  const due = buttons.splice(0, later < 0 ? buttons.length : later);
  return due.map(
    ({ button }) =>
      button && (
        <button
          key={button.id}
          type="button"
          id={button.id}
          className="commented-open"
          aria-label={button.label}
          onClick={button.onPress}
        >
          <Icon name="note" />
        </button>
      ),
  );
}

function drawRun(run: Run, drawing: Drawing | null, isAfterNote: boolean): ReactNode {
  switch (run.t) {
    case "text":
      return drawing === null ? drawWords(run, run.s) : drawMarked(run, drawing);
    case "br":
      if (drawing !== null) drawing.at += 1;
      return <br />;
    case "note": {
      if (drawing === null) return null;
      const { notes, idPrefix } = drawing;
      const number = notes.push(run.runs);
      return (
        <a
          className={isAfterNote ? "reader-note reader-note-next" : "reader-note"}
          id={placeId(idPrefix, number)}
          href={`#${noteId(idPrefix, number)}`}
          aria-label={`Footnote ${number}`}
        >
          {number}
        </a>
      );
    }
    default:
      return null;
  }
}

type Words = Extract<Run, { t: "text" }>;

/** In as many pieces as the ends of marks, and of words that have a button, cut it into. */
function drawMarked(run: Words, drawing: Drawing): ReactNode {
  const { marks, at: start } = drawing;
  const end = start + run.s.length;
  const cuts = marks.flatMap(({ from, to }) => [from, to]).filter((at) => at > start && at < end);
  const ends = [...new Set([...cuts, end])].sort((one, other) => one - other);
  return ends.map((to) => {
    const from = drawing.at;
    drawing.at = to;
    const words = drawWords(run, run.s.slice(from - start, to - start));
    const isMarked = marks.some((mark) => mark.from < to && mark.to > from);
    return (
      <Fragment key={to}>
        {isMarked ? <mark className="commented">{words}</mark> : words}
        {to < end && drawButtons(drawing)}
      </Fragment>
    );
  });
}

function drawWords(look: Words, some: string): ReactNode {
  let words: ReactNode = some;
  if (look.sc) words = <span className="small-caps">{words}</span>;
  if (look.sup) words = <sup>{words}</sup>;
  if (look.sub) words = <sub>{words}</sub>;
  if (look.b) words = <b>{words}</b>;
  if (look.i) words = <i>{words}</i>;
  return words;
}
