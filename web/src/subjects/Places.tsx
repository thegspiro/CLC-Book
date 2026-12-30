/** Every place in the texts that is tagged with a record, by chapter, on the page of the record. */

import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { useMe } from "../session";
import { Button } from "../ui/Button";
import { useOutline } from "../writing/outline";
import { everyPiece, findHeading, numbered, titled } from "../writing/tree";
import type { OutlineData } from "../writing/types";
import { useNews } from "../writing/useDesks";
import { count, counted } from "../writing/words";
import { endIn } from "./search";
import { subjectsServer } from "./server";
import type { Subject, TaggedPiece } from "./types";
import { useReading } from "./useReading";

/** So many of a chapter are shown at first. */
const MOST = 10;
/** So many characters of the words are sent. */
const EXCERPT_LENGTH = 80;

type Place = TaggedPiece["tags"][number];

/** Those of this record, and of all that were merged into it. */
function placesOf(pieces: TaggedPiece[], all: Subject[], id: number): TaggedPiece[] {
  const here = new Set(all.filter((one) => endIn(all, one.id)?.id === id).map((one) => one.id));
  return pieces
    .map(({ piece_id, tags }) => ({
      piece_id,
      tags: tags.filter(({ subject_id }) => here.has(subject_id)),
    }))
    .filter(({ tags }) => tags.length > 0);
}

export function Places({ subject, all }: { subject: Subject; all: Subject[] }) {
  const { user_key } = useMe();
  const [server] = useState(() => subjectsServer(user_key));
  const { outline, reload } = useOutline();
  const { waiting } = useNews();
  const isFirst = useRef(true);
  const { data, hasFailed, again } = useReading(
    async () => {
      // The names of the chapters. The page has just read them when it opens.
      if (!isFirst.current) void reload();
      isFirst.current = false;
      return (await server.tags()).pieces;
    },
    // What waited to be saved may be in the book now.
    waiting.map(({ piece }) => piece).join(),
  );
  const found = placesOf(data ?? [], all, subject.id);
  const places = found.flatMap(({ tags }) => tags);
  const passing = places.filter(({ listed }) => !listed).length;
  const isPerson = subject.kind === "person";
  return (
    <section className="source-cited" aria-labelledby="places-title">
      <h2 id="places-title">Where the book names {isPerson ? "them" : "it"}</h2>
      {hasFailed && (
        <div className="source-claims-failed">
          <p>
            {data === null
              ? "The texts could not be read, so it is not known where."
              : "This may be out of date, as the texts could not be read again."}
          </p>
          <Button onClick={again}>Try again</Button>
        </div>
      )}
      {data === null && !hasFailed && <p className="quiet">Looking in the texts</p>}
      {data !== null && places.length === 0 && (
        <p className="quiet">
          No place is tagged with {isPerson ? "them" : "it"}
          {!subject.removed && " yet"}.
        </p>
      )}
      {places.length > 0 && (
        <p className="quiet">
          {`${counted(places.length, "place")} in ${counted(found.length, "text")}.`}
          {passing > 0 &&
            ` ${count(passing)} of them ${passing === 1 ? "is a passing mention" : "are passing mentions"}.`}
        </p>
      )}
      {found.length > 0 && (
        <ul>
          {found.map((piece) => (
            <InPiece key={piece.piece_id} {...{ piece, outline }} />
          ))}
        </ul>
      )}
      {!subject.removed && (
        <p>
          <Link className="link link-tall" to={`/people/mentions?of=${subject.id}`}>
            Find mentions
          </Link>
          <span className="quiet">that are not tagged yet</span>
        </p>
      )}
    </section>
  );
}

function InPiece(props: { piece: TaggedPiece; outline: OutlineData | null }) {
  const { piece, outline } = props;
  const { piece_id, tags } = piece;
  const [isAll, setAll] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  // The button is gone by then.
  useEffect(() => {
    if (isAll) list.current?.querySelector<HTMLElement>(`li:nth-child(${MOST + 1}) a`)?.focus();
  }, [isAll]);
  // The outline may not be there, or be a moment older than a new chapter.
  const found = outline && everyPiece(outline).find(({ entry }) => entry.id === piece_id);
  const sectionOf = ({ section_id: heading_id }: Place) =>
    outline && heading_id !== null ? findHeading(outline, { piece_id, heading_id }) : undefined;
  return (
    <li>
      <p>
        <Link className="link link-tall" to={`/write/${piece_id}`} dir="auto">
          {found ? numbered(found.entry) : "A chapter"}
        </Link>
        {found && found.shelf === "aside" && <span className="quiet">set aside</span>}
      </p>
      <ul ref={list}>
        {(isAll ? tags : tags.slice(0, MOST)).map((tag) => {
          const section = sectionOf(tag);
          const about = [
            section && `in “${titled(section.title)}”`,
            tag.note_id !== null && "in a footnote",
            !tag.listed && "passing mention",
          ];
          const { excerpt } = tag;
          return (
            <li key={tag.id}>
              <Link className="link link-tall" to={`/write/${piece_id}#${tag.id}`} dir="auto">
                {excerpt.trim() || "These words"}
                {excerpt.length >= EXCERPT_LENGTH && " …"}
              </Link>
              <span className="quiet">{about.filter(Boolean).join(", ")}</span>
            </li>
          );
        })}
      </ul>
      {!isAll && tags.length > MOST && (
        <button
          type="button"
          className="link-button"
          onClick={() => {
            setAll(true);
          }}
        >
          Show all {count(tags.length)}
        </button>
      )}
    </li>
  );
}
