import { Fragment, type ReactNode } from "react";
import { Icon } from "../ui/Icon";
import type { Block, Run } from "./types";

type Note = Run[];

/**
 * The text of a shared part, with its footnotes in a list at the end. An `idPrefix` keeps the
 * footnotes of two texts on one page apart.
 */
export function Blocks({ blocks, idPrefix }: { blocks: readonly Block[]; idPrefix: string }) {
  // Filled while the text is drawn, which puts the footnotes in the order in which they stand.
  const notes: Note[] = [];
  const text = drawBlocks(blocks, { notes, idPrefix });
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
}

function drawBlocks(blocks: readonly Block[], drawing: Drawing): ReactNode {
  return blocks.map((block, index) => <Fragment key={index}>{drawBlock(block, drawing)}</Fragment>);
}

function drawBlock(block: Block, drawing: Drawing): ReactNode {
  switch (block.t) {
    case "p":
      return <p>{drawRuns(block.runs, drawing)}</p>;
    case "h": {
      // The title of the part is the h1.
      const Heading = block.level === 1 ? "h2" : "h3";
      return <Heading>{drawRuns(block.runs, drawing)}</Heading>;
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

/** Without a drawing it is the text of a footnote, which has none of its own. */
function drawRuns(runs: readonly Run[], drawing: Drawing | null): ReactNode {
  return runs.map((run, index) => (
    <Fragment key={index}>{drawRun(run, drawing, runs[index - 1]?.t === "note")}</Fragment>
  ));
}

function drawRun(run: Run, drawing: Drawing | null, isAfterNote: boolean): ReactNode {
  switch (run.t) {
    case "text": {
      let words: ReactNode = run.s;
      if (run.sc) words = <span className="small-caps">{words}</span>;
      if (run.sup) words = <sup>{words}</sup>;
      if (run.sub) words = <sub>{words}</sub>;
      if (run.b) words = <b>{words}</b>;
      if (run.i) words = <i>{words}</i>;
      return words;
    }
    case "br":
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
