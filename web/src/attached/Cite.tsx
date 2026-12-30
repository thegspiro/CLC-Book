/** Takes a place in a text or a recording along to a chapter. */

import { useState } from "react";
import { Link } from "react-router";
import type { Locator } from "../../../citations/src/types.ts";
import { useMe } from "../session";
import { Button } from "../ui/Button";
import { carry } from "./carried";
import { locatorWords } from "./words";

/** What was pressed last, and what is said of it. */
export function useCite(source: { id: number; title: string }) {
  const { user_key } = useMe();
  const [taken, setTaken] = useState<string | null>(null);
  return {
    taken,
    cite: (locator: Locator | null) => {
      carry(user_key, { source_id: source.id, locator, title: source.title });
      const where = locatorWords(locator);
      setTaken(where === "" ? "this source" : where);
    },
  };
}

export function CiteButton(props: {
  locator: Locator | null;
  onCite: (at: Locator | null) => void;
}) {
  const { locator, onCite } = props;
  const where = locatorWords(locator);
  return (
    <Button
      // Or the words that are selected would not be any more.
      onPointerDown={(event) => {
        event.preventDefault();
      }}
      onClick={() => {
        onCite(locator);
      }}
    >
      {where === "" ? "Cite this source" : `Cite ${where}`}
    </Button>
  );
}

export function Taken({ taken }: { taken: string | null }) {
  return (
    <p role="status" className="attached-taken">
      {taken !== null && (
        <>
          {`Ready to cite: ${taken}. In your chapter, put the cursor where the footnote goes, press Cite, and it comes first in the list. `}
          <Link className="link" to="/write">
            Go to your chapter
          </Link>
        </>
      )}
    </p>
  );
}
