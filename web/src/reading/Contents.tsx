import { Link } from "react-router";
import { Title } from "../ui/Title";
import { Enter } from "./Enter";
import type { SharedPart, Shelf } from "./types";

interface Props {
  shelf: Shelf;
  /** The title of the book, or what stands for it. */
  book: string;
  entered: () => void;
}

/** The front page: what this reader may open, and where a guest types the password. */
export function Contents({ shelf, book, entered }: Props) {
  const { author, parts, is_guest, asks } = shelf;
  return (
    <div className="reader">
      <header className="reader-head">
        <Title late names={book}>
          {book}
        </Title>
        {author !== "" && <p className="quiet">{author}</p>}
      </header>
      {parts.length > 0 ? (
        <PartList parts={parts} />
      ) : (
        <p>{is_guest ? "There is nothing to read here yet." : "Nothing is public yet."}</p>
      )}
      {asks && !is_guest && (
        <section className="reader-enter" aria-labelledby="for-guests">
          <h2 id="for-guests">For guests</h2>
          <p>If you were given a password, type it here to read more.</p>
          <Enter entered={entered} />
        </section>
      )}
    </div>
  );
}

export function PartList({ parts }: { parts: readonly SharedPart[] }) {
  return (
    <ul className="reader-parts">
      {parts.map(({ slug, title, audience }) => (
        <li key={slug}>
          <Link to={`/read/${encodeURIComponent(slug)}`}>{title}</Link>
          {audience === "guests" && <span className="quiet">For guests</span>}
        </li>
      ))}
    </ul>
  );
}
