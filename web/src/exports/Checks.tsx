import { useId, useState } from "react";
import { Link } from "react-router";
import { exportMessage } from "../messages";
import { useMe } from "../session";
import { Icon } from "../ui/Icon";
import { may } from "../writing/places";
import { addressOf } from "../writing/tree";
import type { OutlineData } from "../writing/types";
import { count } from "../writing/words";
import type { CheckPlace, Kind, Scope } from "./types";
import type { useChecks } from "./useChecks";
import { checkLines, placeName, type CheckLine } from "./words";

/** So many missing characters are shown. The places tell of the others. */
const MOST_SHOWN = 12;

/** Where the words of the title page are changed, which only an admin can do. */
const TITLE_PAGE = "/export/layout";

function hrefOf(place: CheckPlace, code: string): string {
  const { piece_id, heading_id, source_id, subject_id, photo_id = null } = place;
  if (photo_id !== null) return `/photos/${photo_id}`;
  if (subject_id !== null) {
    if (code === "name_untagged") return `/people/mentions?of=${subject_id}`;
    if (code === "stand_in_missing") return `/people/${subject_id}`;
  }
  if (piece_id === null) {
    if (source_id !== null) return `/sources/${source_id}`;
    return subject_id === null ? TITLE_PAGE : `/people/${subject_id}`;
  }
  return addressOf({ piece_id, ...(heading_id === null ? {} : { heading_id }) });
}

export function Checks(props: {
  scope: Scope;
  kind: Kind;
  outline: OutlineData | null;
  looked: ReturnType<typeof useChecks>;
}) {
  const { scope, kind, outline, looked } = props;
  const { checks, error, isReading, again } = looked;
  const id = useId();
  const isNothing = scope?.length === 0;
  const lines = checks === null ? null : checkLines(checks, kind);
  return (
    <section className="export-part" aria-labelledby={id}>
      <h2 id={id}>Before you print</h2>
      {isNothing ? (
        <p className="quiet">
          {outline === null
            ? "What you choose is looked through."
            : "Choose at least one chapter, and what is in it is looked through."}
        </p>
      ) : error !== null ? (
        <ul className="checks">
          <li className="check">
            <Icon name="attention" />
            <p role="alert">{`The book could not be looked through. ${exportMessage(error)}`}</p>
            <button type="button" className="link-button" aria-disabled={isReading} onClick={again}>
              Try again
            </button>
          </li>
        </ul>
      ) : lines === null ? (
        <p className="loading" role="status">
          Looking through the book
        </p>
      ) : (
        <ul className="checks" aria-busy={isReading}>
          {lines.map((line) => (
            <Line key={line.key} {...{ line, outline }} />
          ))}
          {lines.length === 0 && (
            <li className="check check-well">
              <Icon name="check" />
              <p>Nothing needs another look</p>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}

function Line({ line, outline }: { line: CheckLine; outline: OutlineData | null }) {
  const { words, characters, places } = line;
  const isAdmin = may(useMe().role, "arrange the book");
  const [isOpen, setOpen] = useState(false);
  const id = useId();
  const [first] = places;
  const more = characters.length - MOST_SHOWN;
  const about = <span className="sr-only">{` ${words}`}</span>;
  // What is said about the title page is changed where the title is.
  const href = first === undefined ? TITLE_PAGE : hrefOf(first, line.key);
  const canGo = isAdmin || href !== TITLE_PAGE;
  return (
    <li>
      <div className="check">
        <Icon name="attention" />
        <div>
          <p>{words}</p>
          {characters.length > 0 && (
            <p className="check-characters">
              {characters.slice(0, MOST_SHOWN).map((one) => (
                <bdi key={one}>{one}</bdi>
              ))}
              {more > 0 && <span>{`and ${count(more)} more`}</span>}
            </p>
          )}
          {places.length < 2 && !canGo && <AskAdmin />}
        </div>
        {places.length > 1 ? (
          <button
            type="button"
            className="link-button"
            aria-expanded={isOpen}
            aria-controls={isOpen ? id : undefined}
            onClick={() => {
              setOpen(!isOpen);
            }}
          >
            Review{about}
          </button>
        ) : (
          canGo && (
            <Link className="link link-tall" to={href}>
              Review{about}
            </Link>
          )
        )}
      </div>
      {isOpen && places.length > 1 && (
        <ul id={id} className="check-places">
          {places.map((place, at) => (
            <li key={at}>
              <Place {...{ place, outline, isAdmin }} code={line.key} about={place.about} />
            </li>
          ))}
          {line.count > places.length && (
            <li className="quiet check-more">{`And ${count(line.count - places.length)} more`}</li>
          )}
        </ul>
      )}
    </li>
  );
}

const AskAdmin = () => <p className="quiet">The person who runs the book can change it.</p>;

function Place(props: {
  place: CheckPlace;
  outline: OutlineData | null;
  isAdmin: boolean;
  code: string;
  about: string | null;
}) {
  const { place, outline, isAdmin, code, about } = props;
  const href = hrefOf(place, code);
  const inside = (
    <>
      <span className="check-place-name">{placeName(outline, place)}</span>
      {about !== null && <span className="quiet">{about}</span>}
      {place.excerpt !== "" && (
        <span className="check-excerpt" dir="auto">
          {place.excerpt}
        </span>
      )}
    </>
  );
  if (href === TITLE_PAGE && !isAdmin)
    return (
      <div className="check-place">
        {inside}
        <AskAdmin />
      </div>
    );
  return (
    <Link className="check-place" to={href}>
      {inside}
    </Link>
  );
}
