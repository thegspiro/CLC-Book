import { useId, useState } from "react";
import { Field } from "../ui/Field";
import { isTooLong, tidy } from "../writing/title";
import { titled } from "../writing/tree";
import { counted } from "../writing/words";
import type { Desk } from "./desk";
import type { Book } from "./book";
import { placeOfPiece } from "./words";

export function Chapters({ desk }: { desk: Desk }) {
  return (
    <ul className="import-list">
      {desk.book.pieces.map((one) => (
        <One key={one.piece.index} one={one} desk={desk} />
      ))}
    </ul>
  );
}

function One({ one, desk }: { one: Book["pieces"][number]; desk: Desk }) {
  const { piece, title } = one;
  const { index, place, number, words, counts, first_words } = piece;
  const id = useId();
  const [typed, setTyped] = useState(title);
  // With no title in the file there is a field from the beginning, and it stays.
  const [opens, setOpens] = useState(piece.title === "");
  const change = (words: string) => {
    setTyped(words);
    const own = tidy(words);
    if (isTooLong(own)) return;
    const isAsFound = own === "" || own === piece.title;
    desk.type({ kind: "title", item: `${index}`, value: isAsFound ? null : { title: own } });
  };
  const about = [
    number === null ? placeOfPiece[place] : `Chapter ${number}`,
    counted(words, "word"),
    ...(counts.footnotes > 0 ? [counted(counts.footnotes, "footnote")] : []),
    ...(counts.pictures > 0 ? [counted(counts.pictures, "picture")] : []),
    ...(counts.signs > 0 ? [counted(counts.signs, "place marked ##", "places marked ##")] : []),
    ...(counts.sources_needed > 0
      ? [counted(counts.sources_needed, "source needed", "sources needed")]
      : []),
  ].join(" · ");
  return (
    <li className="import-row">
      {opens ? (
        <div className="import-title" aria-describedby={`${id}-first`}>
          <Field
            label={
              piece.title === ""
                ? number === null
                  ? `Title of the page that begins “${first_words}”`
                  : `Title of chapter ${number}`
                : `Title in place of “${piece.title}”`
            }
            placeholder={titled(piece.title)}
            value={typed}
            error={isTooLong(tidy(typed)) ? "Make it 300 characters or shorter." : null}
            autoComplete="off"
            autoFocus={piece.title !== ""}
            dir="auto"
            onChange={change}
          />
        </div>
      ) : (
        <h2 dir="auto">{title}</h2>
      )}
      <p className="quiet">{about}</p>
      {piece.title === "" && (
        <p id={`${id}-first`} className="import-before" dir="auto">
          {first_words === "" ? "There are no words in it." : `It begins: “${first_words}”`}
        </p>
      )}
      {!opens && (
        <button
          type="button"
          className="link-button"
          onClick={() => {
            setOpens(true);
          }}
        >
          Change the title <span className="sr-only">{title}</span>
        </button>
      )}
    </li>
  );
}
