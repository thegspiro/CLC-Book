import { useRef } from "react";
import { Link } from "react-router";
import { useReading } from "../subjects/useReading";
import { Button } from "../ui/Button";
import { useOutline } from "../writing/outline";
import { everyPiece, findHeading, numbered, titled } from "../writing/tree";
import { useNews } from "../writing/useDesks";
import { usePhotos } from "./PhotosProvider";
import type { Photo } from "./types";

/** Every place in the texts that shows a photo, on the page of the photo. */
export function InTheBook({ photo }: { photo: Photo }) {
  const { server } = usePhotos(false);
  const { outline, reload } = useOutline();
  const { waiting } = useNews();
  const isFirst = useRef(true);
  const { data, hasFailed, again } = useReading(
    async () => {
      // The names of the chapters. The page has just read them when it opens.
      if (!isFirst.current) void reload();
      isFirst.current = false;
      return server.used();
    },
    // What waited to be saved may be in the book now.
    waiting.map(({ piece }) => piece).join(),
  );
  const places = data?.[photo.id] ?? [];
  return (
    <section className="source-cited" aria-labelledby="in-book-title">
      <h2 id="in-book-title">In the book</h2>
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
        <p className="quiet">This photo is not in the book{!photo.removed && " yet"}.</p>
      )}
      {places.length > 0 && (
        <ul>
          {places.map(({ piece_id, block_id, section_id: heading_id }) => {
            const found = outline && everyPiece(outline).find(({ entry }) => entry.id === piece_id);
            const section =
              outline && heading_id !== null
                ? findHeading(outline, { piece_id, heading_id })
                : undefined;
            return (
              <li key={block_id}>
                <p>
                  <Link className="link link-tall" to={`/write/${piece_id}#${block_id}`} dir="auto">
                    {found ? numbered(found.entry) : "A chapter"}
                  </Link>
                  <span className="quiet">
                    {[
                      section && `in “${titled(section.title)}”`,
                      found && found.shelf === "aside" && "set aside",
                    ]
                      .filter(Boolean)
                      .join(", ")}
                  </span>
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
