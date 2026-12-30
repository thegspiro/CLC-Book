/** Also found: what to know about the rest of the file. */

import { useState } from "react";
import { Icon } from "../ui/Icon";
import { counted } from "../writing/words";
import { nameOfPiece } from "./book";
import type { Desk } from "./desk";
import type { Found } from "./types";
import { doubtWords, leftOutWords } from "./words";

/** So many of one kind are shown at first. */
const FIRST = 5;

export const othersIn = ({ doubts, left_out, kept }: Found) =>
  new Set(doubts.map(({ kind }) => kind)).size +
  left_out.length +
  Number(kept.index_marks > 0) +
  Number(kept.links > 0);

export function Other({ desk }: { desk: Desk }) {
  const { book } = desk;
  const { doubts, left_out, kept } = book.found;
  const kinds = [...new Set(doubts.map(({ kind }) => kind))];
  if (othersIn(book.found) === 0)
    return <p>There is nothing else to know about this file. All of it came along.</p>;
  return (
    <>
      {kinds.length > 0 && (
        <section className="import-part">
          <h2>To look at</h2>
          <ul className="import-list">
            {kinds.map((kind) => (
              <li key={kind} className="import-row">
                <p>{doubtWords(kind)}</p>
                <Words
                  about={doubtWords(kind)}
                  words={doubts
                    .filter((one) => one.kind === kind)
                    .map(({ words, piece }) => ({
                      words,
                      where: piece === null ? "" : nameOfPiece(book, piece),
                    }))}
                />
              </li>
            ))}
          </ul>
        </section>
      )}
      {(kept.index_marks > 0 || kept.links > 0) && (
        <section className="import-part">
          <h2>Kept for later</h2>
          <ul className="import-list">
            {kept.index_marks > 0 && (
              <li className="import-row">
                <p>
                  {`${counted(kept.index_marks, "mark")} for the index. Chapters cannot hold them yet. All of them are kept with their places, and will be put in when they can.`}
                </p>
              </li>
            )}
            {kept.links > 0 && (
              <li className="import-row">
                <p>
                  {`${counted(kept.links, "link")}, such as those that say “see page”. Chapters cannot hold them yet, so their words stand there as you typed them. All of them are kept with their places, and will be put in when they can.`}
                </p>
              </li>
            )}
          </ul>
        </section>
      )}
      {left_out.length > 0 && (
        <section className="import-part">
          <h2>Left out</h2>
          <ul className="import-list">
            {left_out.map(({ kind, title, words }, at) => (
              <li key={at} className="import-row">
                <p>{leftOutWords(kind)}</p>
                <LeftOut {...{ title, words }} about={leftOutWords(kind)} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

function Words(props: { words: { words: string; where: string }[]; about: string }) {
  const { about } = props;
  const words = props.words.filter(({ words, where }) => words !== "" || where !== "");
  const [isOpen, setOpen] = useState(false);
  const shown = isOpen ? words : words.slice(0, FIRST);
  if (words.length === 0) return null;
  return (
    <>
      <ul className="import-words">
        {shown.map(({ words, where }, at) => (
          <li key={at} dir="auto">
            {words !== "" && <span className="import-before">{words}</span>}
            {where !== "" && <span className="quiet">{where}</span>}
          </li>
        ))}
      </ul>
      {words.length > FIRST && (
        <button
          type="button"
          className="link-button"
          aria-expanded={isOpen}
          onClick={() => {
            setOpen(!isOpen);
          }}
        >
          {isOpen ? "Show fewer" : `Show all ${words.length}`}{" "}
          <span className="sr-only">{about}</span>
        </button>
      )}
    </>
  );
}

function LeftOut({ title, words, about }: { title: string; words: string; about: string }) {
  const [isOpen, setOpen] = useState(false);
  if (words.trim() === "") return null;
  return (
    <div>
      <button
        type="button"
        className="below-open"
        aria-expanded={isOpen}
        onClick={() => {
          setOpen(!isOpen);
        }}
      >
        {title === "" ? "Its words" : `The words under “${title}”`}
        <span className="sr-only">{about}</span>
        <Icon name={isOpen ? "down" : "right"} />
      </button>
      {isOpen && (
        <p className="import-left-out" dir="auto">
          {words}
        </p>
      )}
    </div>
  );
}
