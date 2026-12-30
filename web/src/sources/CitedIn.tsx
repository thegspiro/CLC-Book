/** In which chapters a source is cited, on its page and before it is removed. */

import { Link } from "react-router";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { counted } from "../writing/words";
import { citingOf, useBookNotes, type Citing } from "./bookNotes";
import type { Source } from "./types";

const times = (count: number) => counted(count, "footnote");

export function CitedIn({ source: { id, removed } }: { source: Source }) {
  const { notes, error, outline, again } = useBookNotes();
  const found = notes === null ? [] : citingOf(notes, outline, id);
  return (
    <section className="source-cited" aria-labelledby="cited-title">
      <h2 id="cited-title">Cited in</h2>
      {error !== null && (
        <div className="source-claims-failed">
          <p>
            {notes === null
              ? "The chapters could not be read, so it is not known where it is cited."
              : "This may be out of date, as the chapters could not be read again."}
          </p>
          <Button onClick={again}>Try again</Button>
        </div>
      )}
      {notes === null && error === null && <p className="quiet">Looking in the chapters</p>}
      {notes !== null && found.length === 0 && (
        <p className="quiet">No footnote cites it{!removed && " yet"}.</p>
      )}
      {found.length > 0 && (
        <ul>
          {found.map(({ piece_id, name, isAside, count, sections }) => (
            <li key={piece_id}>
              <p>
                <Link className="link link-tall" to={`/write/${piece_id}`} dir="auto">
                  {name}
                </Link>
                <span className="quiet">{`${isAside ? "set aside, " : ""}${times(count)}`}</span>
              </p>
              {sections.length > 0 && (
                <ul>
                  {sections.map((section) => (
                    <li key={section.id}>
                      <Link
                        className="link link-tall"
                        to={`/write/${piece_id}#${section.id}`}
                        dir="auto"
                      >
                        {section.title}
                      </Link>
                      <span className="quiet">{times(section.count)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Only for a source that is cited. All others are removed at once, as that can be undone. */
export function AskToRemove(props: {
  citing: Citing[];
  onRemove: () => void;
  onClose: () => void;
}) {
  const { citing, onRemove, onClose } = props;
  return (
    <Dialog title="Remove this source?" onClose={onClose}>
      <p>It is cited in:</p>
      <ul className="source-cited-places">
        {citing.map(({ piece_id, name, isAside, count }) => (
          <li key={piece_id} dir="auto">
            {`${name}, ${isAside ? "set aside, " : ""}${times(count)}`}
          </li>
        ))}
      </ul>
      <p>
        These footnotes stay, and print as they do now. The source is out of the list, and can be
        put back. Chapters in the trash are not counted here.
      </p>
      <div className="actions">
        <Button onClick={onRemove}>Remove</Button>
        <Button kind="main" data-focus="" onClick={onClose}>
          Keep it
        </Button>
      </div>
    </Dialog>
  );
}
