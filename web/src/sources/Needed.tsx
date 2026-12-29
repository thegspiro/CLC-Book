/** The claims of the book that still need a source, so that they can be worked through together. */

import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { Button } from "../ui/Button";
import { count, counted } from "../writing/words";
import { claimsIn, type useBookNotes } from "./bookNotes";

/** More than these are shown when they are asked for, or the sources would be far down. */
const FEW = 5;

export function Needed({ book }: { book: ReturnType<typeof useBookNotes> }) {
  const { notes, error, outline, again } = book;
  const [all, setAll] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    // The button that had the focus is gone.
    if (all) list.current?.querySelectorAll("a").item(FEW).focus();
  }, [all]);
  const claims = notes === null ? [] : claimsIn(notes, outline);
  if (claims.length === 0 && error === null) return null;
  const shown = all ? claims : claims.slice(0, FEW);
  return (
    <section className="source-claims" aria-labelledby="claims-title">
      <div className="source-claims-head">
        <h2 id="claims-title">Claims that need a source</h2>
        {notes !== null && <span className="quiet">{counted(claims.length, "claim")}</span>}
      </div>
      {error !== null && (
        <div className="source-claims-failed">
          <p>
            {notes === null
              ? "They could not be read from the chapters."
              : "This list may be out of date, as the chapters could not be read again."}
          </p>
          <Button onClick={again}>Try again</Button>
        </div>
      )}
      <ul ref={list}>
        {shown.map(({ id, piece_id, note, excerpt, where }) => (
          <li key={`${piece_id} ${id}`}>
            <Link to={`/write/${piece_id}#${id}`}>
              <b dir="auto">{excerpt === "" ? "A line with no words" : excerpt}</b>
              {note !== "" && (
                <span className="source-claim-note" dir="auto">
                  {note}
                </span>
              )}
              <span className="quiet" dir="auto">
                {where}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      {claims.length > shown.length && (
        <button
          type="button"
          className="link-button source-claims-all"
          onClick={() => {
            setAll(true);
          }}
        >
          {`Show all ${count(claims.length)}`}
        </button>
      )}
    </section>
  );
}
