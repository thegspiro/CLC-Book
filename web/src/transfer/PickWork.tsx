/** Finds one of the sources of the file, or of the library, by any words of it. */

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { kinds } from "../sources/kinds";
import { searchSources } from "../sources/search";
import type { Source } from "../sources/types";
import { lineFor } from "../sources/words";
import { Button } from "../ui/Button";
import { count } from "../writing/words";
import type { SeenWork } from "./book";
import type { Desk } from "./desk";

/** So many are listed. Whoever looks for another one types more of it. */
const MOST = 30;

/** One of the file, or a source of the library that the file does not speak of. */
export type Picked = { work: SeenWork; source: null } | { work: null; source: Source };

/** So that it can be searched and named as any source. */
export const asSource = ({ id, content, work }: SeenWork): Source => ({
  ...{ ...content, note: work.words, id },
  ...{ revision: 1, updated_at: "", removed: false },
});

export function WorkName({ source, isInLibrary }: { source: Source; isInLibrary: boolean }) {
  const { who, what, when } = lineFor(source);
  const about = [who.replace(/\.$/, ""), kinds[source.kind].label, when].filter(
    (one) => one !== "",
  );
  return (
    <>
      <b dir="auto">{what}</b>
      <span dir="auto">
        {about.join(" · ")}
        {isInLibrary && " · In your sources already"}
      </span>
    </>
  );
}

export function PickWork(props: {
  desk: Desk;
  /** These cannot be meant. */
  without?: (work: SeenWork) => boolean;
  /** Comes first, such as the one that was found. */
  first?: SeenWork | null;
  /** Whether a source that is only in the library can be chosen too. */
  withLibrary: boolean;
  onPick: (picked: Picked) => void;
  onCancel: () => void;
}) {
  const { desk, without, first = null, withLibrary, onPick, onCancel } = props;
  const id = useId();
  const [words, setWords] = useState("");
  const [at, setAt] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const { book, library } = desk;
  const all = useMemo(() => {
    const known = new Map<Source, Picked>();
    const ids = new Set<number>();
    for (const work of book.works) {
      if (work.main !== work.key || work.isSkipped || without?.(work)) continue;
      ids.add(work.id);
      known.set(asSource(work), { work, source: null });
    }
    if (withLibrary)
      for (const source of library ?? [])
        if (!source.removed && !ids.has(source.id)) known.set(source, { work: null, source });
    return known;
  }, [book, library, without, withLibrary]);
  const found = useMemo(() => {
    const some = searchSources([...all.keys()], words);
    const isFirst = (one: Source) => first !== null && all.get(one)?.work?.key === first.key;
    return words.trim() === ""
      ? [...some.filter(isFirst), ...some.filter((one) => !isFirst(one))]
      : some;
  }, [all, words, first]);
  const shown = found.slice(0, MOST);
  useEffect(() => {
    list.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  }, [at]);
  const pick = (one: Source | undefined) => {
    const picked = one === undefined ? undefined : all.get(one);
    if (picked !== undefined) onPick(picked);
  };
  return (
    <div className="source-picker import-pick">
      <div className="field">
        <label htmlFor={id}>Find a source</label>
        <input
          id={id}
          type="text"
          role="combobox"
          autoComplete="off"
          data-focus=""
          dir="auto"
          aria-expanded={shown.length > 0}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={shown.length > 0 ? `${id}-${at}` : undefined}
          aria-describedby={`${id}-say`}
          value={words}
          onChange={(event) => {
            setWords(event.target.value);
            setAt(0);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") {
              event.preventDefault();
              pick(shown[at]);
            }
            const to = { ArrowDown: at + 1, ArrowUp: at - 1 }[event.key];
            if (to === undefined) return;
            event.preventDefault();
            setAt(Math.max(0, Math.min(shown.length - 1, to)));
          }}
        />
      </div>
      <ul
        ref={list}
        id={`${id}-list`}
        role="listbox"
        aria-label="Sources"
        hidden={shown.length === 0}
      >
        {shown.map((source, index) => (
          <li
            key={source.id}
            id={`${id}-${index}`}
            role="option"
            aria-selected={index === at}
            // The field keeps the focus, and the keys of a phone stay.
            onMouseDown={(event) => {
              event.preventDefault();
            }}
            onClick={() => {
              pick(source);
            }}
          >
            <WorkName source={source} isInLibrary={all.get(source)?.work?.isInLibrary ?? true} />
          </li>
        ))}
      </ul>
      <p id={`${id}-say`} role="status" className="quiet">
        {all.size === 0
          ? "There are no other sources."
          : found.length === 0
            ? "No source has these words."
            : found.length > MOST
              ? `These are ${count(MOST)} of ${count(found.length)}. Type more to find another.`
              : ""}
      </p>
      <div className="actions">
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}
