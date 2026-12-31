/** Finds a source by any words of it, and then asks for the place in it. Goes into a dialog. */

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { Locator } from "../../../../citations/src/types.ts";
import { isInWord, useSingleEnter } from "../../held";
import { useMe } from "../../session";
import { draftBy, draftsOf, dropDraft } from "../../sources/drafts";
import { contentOf, emptyForm, type Form } from "../../sources/form";
import { kinds } from "../../sources/kinds";
import { searchSources } from "../../sources/search";
import { NewSource } from "../../sources/SourceEditor";
import { useSources } from "../../sources/SourcesProvider";
import type { Source } from "../../sources/types";
import { lineFor, titleOf } from "../../sources/words";
import { recall, remember } from "../../stored";
import { Button } from "../../ui/Button";
import { count } from "../words";
import { InItsText } from "./InItsText";
import { PlaceField } from "./PlaceField";

export interface Picked {
  source_id: number;
  locator: Locator | null;
}

const USED = "notes.used";
/** So many of those that were used last come first. */
const LAST = 8;
/** So many are listed. Whoever looks for another one types more of it. */
const MOST = 30;

function usedLast(userKey: string): number[] {
  const stored = recall(USED, userKey);
  return Array.isArray(stored) ? stored.filter((id): id is number => typeof id === "number") : [];
}

/** By whom it is, what kind it is, and from when: "Doe, Ann. Book, 1987". */
export function aboutSource(source: Source): string {
  const { who, when } = lineFor(source);
  const kind = [kinds[source.kind].label, when].filter((words) => words !== "").join(", ");
  return who === "" ? kind : `${who.replace(/\.$/, "")}. ${kind}`;
}

export function SourceName({ source }: { source: Source }) {
  return (
    <>
      <b dir="auto">{lineFor(source).what}</b>
      <span dir="auto">{aboutSource(source)}</span>
    </>
  );
}

const formWith = (title: string): Form => ({ ...emptyForm(), text: { title } });

interface Props {
  /** The place to begin with, such as that of the source which another one takes the place of. */
  locator?: Locator | null;
  /** On the button that ends it. Without it, choosing one is all, and no place is asked for. */
  done?: string;
  onDone: (picked: Picked) => void;
  onCancel: () => void;
  /** Takes the one that was chosen, and then another one is looked for. */
  onMore?: ((picked: Picked) => void) | undefined;
  /** With those that were taken before it can end without one more. */
  onEnough?: (() => void) | undefined;
  /** Why it could not be done with the one that was chosen. */
  problem?: string | null;
}

export function SourcePicker(props: Props) {
  const { locator = null, done, onDone, onCancel, onMore, onEnough, problem = null } = props;
  const { user_key } = useMe();
  const { sources, error, busy, reload } = useSources();
  const id = useId();
  const [words, setWords] = useState("");
  /** The one that Enter takes, also if others come before it. Without one it is the first. */
  const [marked, setMarked] = useState<number | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const [place, setPlace] = useState(locator);
  /** While a new source is made: what is kept of it from before, or else what it is named. */
  const [making, setMaking] = useState<{ draft: string | null; title: string } | null>(null);
  /** The words that were looked for are kept under this, once they are those of a new source. */
  const keptAs = useRef<string | null>(null);
  const [used] = useState(() => usedLast(user_key));
  const form = useRef<HTMLFormElement>(null);
  const list = useRef<HTMLUListElement>(null);

  const all = useMemo(() => sources?.filter(({ removed }) => !removed) ?? [], [sources]);
  const found = useMemo(() => {
    const some = searchSources(all, words);
    if (words.trim() !== "") return some;
    const last = used.flatMap((one) => some.find((source) => source.id === one) ?? []);
    return [...last, ...some.filter((source) => !last.includes(source))];
  }, [all, words, used]);
  const shown = found.slice(0, MOST);
  const at = Math.max(
    0,
    shown.findIndex((source) => source.id === marked),
  );
  const chosen = all.find((source) => source.id === picked);
  const hasPicked = chosen !== undefined;

  // The next thing to type in.
  const step = hasPicked ? "place" : making === null ? "find" : "make";
  useSingleEnter(step);
  const wasAt = useRef(step);
  useEffect(() => {
    if (wasAt.current === step) return;
    wasAt.current = step;
    form.current?.querySelector<HTMLInputElement>("input")?.focus();
  }, [step]);
  useEffect(() => {
    list.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  }, [at]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (isInWord(event.nativeEvent)) return;
    if (event.key === "Enter") {
      event.preventDefault();
      pick(shown[at]);
      return;
    }
    const to = { ArrowDown: at + 1, ArrowUp: at - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    setMarked(shown[(to + shown.length) % shown.length]?.id ?? null);
  };
  const take = (chosen: Source) => {
    remember(
      USED,
      user_key,
      [chosen.id, ...usedLast(user_key).filter((one) => one !== chosen.id)].slice(0, LAST),
    );
  };
  const end = (chosen: Source, locator: Locator | null) => {
    take(chosen);
    onDone({ source_id: chosen.id, locator });
  };
  const pick = (source: Source | undefined) => {
    if (source === undefined) return;
    if (done === undefined) end(source, null);
    else setPicked(source.id);
  };
  const back = () => {
    if (making === null) return;
    // The words that were only looked for are nothing to go on with.
    const { title } = making;
    const left = keptAs.current === null ? null : draftBy(user_key, keptAs.current);
    if (left !== null && JSON.stringify(left.form) === JSON.stringify(formWith(title)))
      dropDraft(user_key, left.key);
    keptAs.current = null;
    setMaking(null);
  };
  if (making !== null)
    return (
      <Making
        draft={making.draft}
        first={
          making.title === ""
            ? undefined
            : (key) => {
                keptAs.current = key;
                return formWith(making.title);
              }
        }
        onBack={back}
        onMade={(source) => {
          setMaking(null);
          pick(source);
        }}
      />
    );

  const [begun] = draftsOf(user_key).filter(({ source }) => source === null);
  const isKnown = sources !== null;
  const isNone = found.length === 0 && words.trim() !== "";
  let say = "";
  if (!isKnown) say = error === null || busy ? "Getting your sources" : "";
  else if (all.length === 0) say = "There are no sources yet.";
  else if (found.length === 0) say = "No source has these words.";
  else if (found.length > MOST)
    say = `These are ${count(MOST)} of ${count(found.length)}. Type more to find another.`;

  return (
    <form
      ref={form}
      className="source-picker"
      onSubmit={(event) => {
        event.preventDefault();
        if (chosen !== undefined) end(chosen, place);
      }}
    >
      {chosen === undefined ? (
        <>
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
                setMarked(null);
              }}
              onKeyDown={onKeyDown}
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
                <SourceName source={source} />
              </li>
            ))}
          </ul>
          <p id={`${id}-say`} role="status" className="quiet">
            {say}
          </p>
          {!isKnown && error !== null && !busy && (
            <div className="source-picker-failed">
              <p role="alert">Your sources could not be read.</p>
              <Button onClick={() => void reload()}>Try again</Button>
            </div>
          )}
          <div className="actions source-picker-more">
            {isKnown && (
              <Button
                onClick={() => {
                  setMaking({ draft: null, title: isNone ? words.trim() : "" });
                }}
              >
                {isNone ? `Add “${words.trim()}” as a new source` : "Add a new source"}
              </Button>
            )}
            {isKnown && begun !== undefined && (
              <Button
                onClick={() => {
                  setMaking({ draft: begun.key, title: "" });
                }}
              >
                {`Go on with “${titleOf(contentOf(begun.form))}”`}
              </Button>
            )}
            <Button onClick={onCancel}>Cancel</Button>
            {onEnough !== undefined && (
              <Button kind="main" onClick={onEnough}>
                {done}
              </Button>
            )}
          </div>
          {onEnough !== undefined && problem !== null && (
            <p role="alert" className="field-error">
              {problem}
            </p>
          )}
        </>
      ) : (
        <>
          <p className="source-picked">
            <SourceName source={chosen} />
          </p>
          <PlaceField
            value={place}
            editable
            onChange={(next) => {
              setPlace(next);
              return true;
            }}
          />
          <InItsText key={chosen.id} source={chosen.id} onPlace={setPlace} />
          {problem !== null && (
            <p role="alert" className="field-error">
              {problem}
            </p>
          )}
          {onMore !== undefined && (
            <div className="source-picker-another">
              <Button
                onClick={() => {
                  take(chosen);
                  onMore({ source_id: chosen.id, locator: place });
                  setPicked(null);
                  setPlace(null);
                  setWords("");
                  setMarked(null);
                }}
              >
                Also cite another source
              </Button>
            </div>
          )}
          <div className="actions source-picker-more">
            <Button
              onClick={() => {
                setPicked(null);
              }}
            >
              Choose another
            </Button>
            <Button onClick={onCancel}>Cancel</Button>
            <Button kind="main" type="submit">
              {done}
            </Button>
          </div>
        </>
      )}
    </form>
  );
}

/** The form of a new source, in the same dialog. */
function Making(props: {
  draft: string | null;
  first: ((key: string) => Form) | undefined;
  onBack: () => void;
  onMade: (source: Source) => void;
}) {
  const { onBack, ...form } = props;
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.focus();
  }, []);
  return (
    <div
      className="source-making"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || isInWord(event.nativeEvent)) return;
        event.preventDefault(); // and the dialog stays
        event.stopPropagation();
        onBack();
      }}
    >
      <div className="source-making-head">
        <h3 ref={title} tabIndex={-1}>
          New source
        </h3>
        <button type="button" className="tool tool-words" onClick={onBack}>
          Back to your sources
        </button>
      </div>
      <NewSource {...form} />
    </div>
  );
}
