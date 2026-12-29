import { useId, useState } from "react";
import { Link } from "react-router";
import { exportMessage } from "../messages";
import { useMe } from "../session";
import { Icon } from "../ui/Icon";
import { may } from "../writing/places";
import { addressOf } from "../writing/tree";
import type { OutlineData } from "../writing/types";
import { count } from "../writing/words";
import type { CheckPlace, Only, Scope } from "./types";
import { useChecks } from "./useChecks";
import { checkLines, placeName, type CheckLine } from "./words";

/** So many missing characters are shown. The places tell of the others. */
const MOST_SHOWN = 12;

/** Where the words of the title page are changed, which only an admin can do. */
const TITLE_PAGE = "/export/layout";

function hrefOf({ piece_id, heading_id }: CheckPlace, only: Only | null): string {
  if (piece_id === null) return only === null ? TITLE_PAGE : "/sources";
  return addressOf({ piece_id, ...(heading_id === null ? {} : { heading_id }) });
}

export function Checks(props: {
  scope: Scope;
  only: Only | null;
  outline: OutlineData | null;
  now: string;
}) {
  const { scope, only, outline, now } = props;
  const { checks, of, error, isReading, again } = useChecks(scope, only, now);
  const id = useId();
  const isNothing = scope?.length === 0;
  const lines = checks === null ? null : checkLines(checks);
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
            <Line key={line.key} {...{ line, outline }} only={of} />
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

function Line(props: { line: CheckLine; outline: OutlineData | null; only: Only | null }) {
  const { line, outline, only } = props;
  const { words, characters, places } = line;
  const isAdmin = may(useMe().role, "arrange the book");
  const [isOpen, setOpen] = useState(false);
  const id = useId();
  const [first] = places;
  const more = characters.length - MOST_SHOWN;
  const about = <span className="sr-only">{` ${words}`}</span>;
  // What is said about the title page is changed where the title is.
  const href = first === undefined ? TITLE_PAGE : hrefOf(first, only);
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
              <Place {...{ place, outline, only, isAdmin }} about={place.about} />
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
  only: Only | null;
  isAdmin: boolean;
  about: string | null;
}) {
  const { place, outline, only, isAdmin, about } = props;
  const href = hrefOf(place, only);
  const inside = (
    <>
      <span className="check-place-name">{placeName(outline, place, only)}</span>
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
