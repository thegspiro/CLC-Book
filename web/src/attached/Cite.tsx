/** Takes a place in a text or a recording along to a chapter. */

import { useRef, useState } from "react";
import { Link } from "react-router";
import type { Locator } from "../../../citations/src/types.ts";
import { codeOf, isEnded, useMe, useSession } from "../session";
import { Button } from "../ui/Button";
import { newId } from "../writing/ids";
import { useAttached } from "./AttachedProvider";
import { carry } from "./carried";
import type { Passage } from "./types";
import { locatorWords, timesIn } from "./words";

/** What was pressed last, and what is said of it. */
export function useCite(
  source: { id: number; title: string },
  onKept?: (passage: Passage) => void,
) {
  const { user_key } = useMe();
  const { ended } = useSession();
  const server = useAttached()?.server;
  const [taken, setTaken] = useState<string | null>(null);
  const [unkept, setUnkept] = useState(false);
  /** How often it was pressed: an answer can come after the next press. */
  const turn = useRef(0);
  return {
    taken,
    /** Whether what is said there could not be kept. The citation is there all the same. */
    unkept,
    /** Of a recording, or of its transcript, what is said there is kept with it. */
    cite: (locator: Locator | null, file: number | null = null) => {
      carry(user_key, { source_id: source.id, locator, title: source.title });
      const where = locatorWords(locator);
      setTaken(where === "" ? "this source" : where);
      setUnkept(false);
      const its = ++turn.current;
      const times = locator?.type === "time" ? timesIn(locator.value) : null;
      if (server === undefined || file === null || times === null || times.ends === null) return;
      const range = { starts: times.starts, ends: times.ends };
      server
        .addPassage({ key: newId(), file_id: file, ...range, note_of: null })
        .then(onKept, (cause: unknown) => {
          const code = codeOf(cause);
          if (isEnded(code)) ended(code);
          if (its === turn.current) setUnkept(true);
        });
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

export function Taken({ taken, unkept }: { taken: string | null; unkept: boolean }) {
  return (
    <p role="status" className="attached-taken">
      {taken !== null && (
        <>
          {`Ready to cite: ${taken}. In your chapter, put the cursor where the footnote goes, press Cite, and it comes first in the list. `}
          {unkept &&
            "What is said there could not be kept with it. You can do that later, in the footnote. "}
          <Link className="link" to="/write">
            Go to your chapter
          </Link>
        </>
      )}
    </p>
  );
}
