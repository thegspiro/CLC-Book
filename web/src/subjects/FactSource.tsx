/** The source of a fact, as the library calls it, and the way there. */

import { Link } from "react-router";
import { useSources } from "../sources/SourcesProvider";
import { titleOf } from "../sources/words";
import { aboutSource } from "../writing/notes/SourcePicker";

export function FactSource({ id }: { id: number }) {
  const { sources, error } = useSources();
  const source = sources?.find((one) => one.id === id);
  if (source === undefined)
    return (
      <span className="quiet">
        {sources !== null
          ? "one that is no longer in your library"
          : error !== null
            ? "it could not be looked up now"
            : "looking it up"}
      </span>
    );
  return (
    <>
      <Link className="link" to={`/sources/${id}`} dir="auto">
        {titleOf(source)}
      </Link>{" "}
      <span className="quiet">
        <bdi>{aboutSource(source)}</bdi>
        {source.removed && ". It was removed from your list"}
      </span>
    </>
  );
}
