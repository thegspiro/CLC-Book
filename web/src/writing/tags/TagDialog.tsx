/** Finds the person, place, or thing that some words are about, or makes a new record for it. */

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { isInWord, useSingleEnter } from "../../held";
import { messageFor } from "../../messages";
import { codeOf } from "../../session";
import { isListed, searchSubjects } from "../../subjects/search";
import { useSubjects } from "../../subjects/SubjectsProvider";
import {
  kinds,
  things,
  type Content,
  type Kind,
  type Subject,
  type Thing,
} from "../../subjects/types";
import { isSame, kindOf, thingLabels, turned } from "../../subjects/words";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { Field } from "../../ui/Field";
import { newId } from "../ids";
import { count } from "../words";

/** So many are listed. Whoever looks for another one types more of it. */
const MOST = 30;
/** More words than these are no name to look for. */
const NAME_LENGTH = 60;
const NAME_MOST = 300;

/** Said where they cannot be tagged, which is after the 20th. */
export const TOO_MANY =
  "These words have as many tags as they can have. Take one of them off first.";

export const CHANGED =
  "The words have changed since you opened this, so nothing was tagged. Press Cancel, select them, and tag them again.";

/**
 * Of each kind the record whose answer was lost, by the name that its form began with. It may
 * have been made. The same try once more, also from another dialog, then makes no second one.
 */
const lost = new Map<Kind, { name: string; key: string }>();

/** The name in the words that were selected, or "" if they are more than a name. */
const nameIn = (words: string) => {
  const name = words
    .replaceAll(/\s+/g, " ")
    .replace(/^[^\p{L}\p{N}]+|[\s,;:!?"”»]+$/gu, "")
    .replace(/['’]s$/iu, "");
  return name.length > NAME_LENGTH ? "" : name;
};

interface Props {
  title: string;
  /** What is to be tagged. */
  words: string;
  /** The words of the problem, or null if it is done. */
  onPick: (subject: Subject) => string | null;
  onClose: () => void;
}

export function TagDialog({ title, words, onPick, onClose }: Props) {
  const { subjects, error, busy, reload } = useSubjects();
  const [name] = useState(() => nameIn(words));
  const [typed, setTyped] = useState(name);
  /** The kind of the record that is being made. */
  const [making, setMaking] = useState<Kind | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const pick = (subject: Subject) => {
    setProblem(onPick(subject));
  };
  useSingleEnter(making === null ? "find" : "make");
  return (
    <Dialog title={title} onClose={onClose}>
      <p className="tag-words">
        <span className="quiet">The words: </span>
        <q dir="auto">{words.length > 200 ? `${words.slice(0, 200).trimEnd()} …` : words}</q>
      </p>
      {making === null ? (
        <Finder
          {...{ subjects, typed, setTyped, busy }}
          failed={subjects === null && error !== null && !busy}
          onAgain={() => void reload()}
          onPick={(subject) => {
            lost.clear(); // it was there to choose, or is no longer wanted
            pick(subject);
          }}
          onMake={setMaking}
          onClose={onClose}
        />
      ) : (
        <Maker
          kind={making}
          name={making === "person" ? turned(typed.trim()) : typed.trim()}
          save="Save and tag"
          onBack={() => {
            setProblem(null);
            setMaking(null);
          }}
          onMade={pick}
        />
      )}
      {problem !== null && (
        <p role="alert" className="field-error">
          {problem}
        </p>
      )}
    </Dialog>
  );
}

/** Also finds a relative: see subjects/Family.tsx. */
export function Finder(props: {
  /** Null until they are read. Those that are not listed are left out. */
  subjects: Subject[] | null;
  /** If only one kind may be found and made. */
  only?: Kind;
  typed: string;
  setTyped: (words: string) => void;
  busy: boolean;
  failed: boolean;
  onAgain: () => void;
  onPick: (subject: Subject) => void;
  onMake: (kind: Kind) => void;
  onClose: () => void;
}) {
  const { subjects, only, typed, setTyped, busy, failed } = props;
  const { onAgain, onPick, onMake, onClose } = props;
  const id = useId();
  /** The one that Enter takes. Without one it is the first, if there is a name to go by. */
  const [marked, setMarked] = useState<number | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const all = useMemo(
    () => subjects?.filter((one) => isListed(one) && (only ?? one.kind) === one.kind) ?? [],
    [subjects, only],
  );
  const found = useMemo(() => searchSubjects(all, typed), [all, typed]);
  const shown = found.slice(0, MOST);
  // One that is gone from the list gives its place to no other.
  const at =
    marked === null
      ? typed.trim() === "" || shown.length === 0
        ? -1
        : 0
      : shown.findIndex((subject) => subject.id === marked);
  // So that another name can be typed at once in the place of what was selected.
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  useEffect(() => {
    list.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  }, [at]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (isInWord(event.nativeEvent)) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (shown[at] !== undefined) onPick(shown[at]);
      return;
    }
    const to = { ArrowDown: at + 1, ArrowUp: Math.max(at, 0) - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    setMarked(shown[(to + shown.length) % shown.length]?.id ?? null);
  };

  let say = "";
  if (subjects === null) say = failed ? "" : "Getting your people and places";
  else if (all.length === 0)
    say =
      only === undefined
        ? "There are no people, places, or things yet. Make the first one."
        : "There is nobody else in the list yet. Make a new one below.";
  else if (found.length === 0)
    say = "No name has these words. Try fewer of them, or make a new one below.";
  else if (found.length > MOST)
    say = `These are ${count(MOST)} of ${count(found.length)}. Type more to find another.`;

  return (
    <div className="source-picker tag-picker">
      <div className="field">
        <label htmlFor={id}>Find a {only ?? "person, place, or thing"}</label>
        <input
          ref={field}
          id={id}
          type="text"
          role="combobox"
          autoComplete="off"
          data-focus=""
          dir="auto"
          aria-expanded={shown.length > 0}
          aria-controls={`${id}-list`}
          aria-autocomplete="list"
          aria-activedescendant={at !== -1 ? `${id}-${at}` : undefined}
          aria-describedby={`${id}-say`}
          value={typed}
          onChange={(event) => {
            setTyped(event.target.value);
            setMarked(null);
          }}
          onKeyDown={onKeyDown}
        />
      </div>
      <ul
        ref={list}
        id={`${id}-list`}
        role="listbox"
        aria-label="People, places, and things"
        hidden={shown.length === 0}
      >
        {shown.map((subject, index) => (
          <li
            key={subject.id}
            id={`${id}-${index}`}
            role="option"
            aria-selected={index === at}
            // The field keeps the focus, and the keys of a phone stay.
            onMouseDown={(event) => {
              event.preventDefault();
            }}
            onClick={() => {
              onPick(subject);
            }}
          >
            <b dir="auto">{subject.name}</b>
            <span dir="auto">{aboutSubject(subject)}</span>
          </li>
        ))}
      </ul>
      <p id={`${id}-say`} role="status" className="quiet">
        {say}
      </p>
      {failed && !busy && (
        <div className="source-picker-failed">
          <p role="alert">Your people and places could not be read.</p>
          <Button onClick={onAgain}>Try again</Button>
        </div>
      )}
      <div className="actions tag-new">
        {subjects !== null &&
          (only === undefined ? kinds : [only]).map((kind) => (
            <Button
              key={kind}
              onClick={() => {
                onMake(kind);
              }}
            >
              {`New ${kind}`}
            </Button>
          ))}
        <Button onClick={onClose}>Cancel</Button>
      </div>
    </div>
  );
}

/** What it is, and what else it is called: "Person. Also Tom, Brother Avery". */
function aboutSubject(subject: Subject): string {
  const others = subject.others.map(({ name }) => name).join(", ");
  return others === "" ? kindOf(subject) : `${kindOf(subject)}. Also ${others}`;
}

/** Only what it cannot be without. The rest can be written on its own page. */
export function Maker(props: {
  kind: Kind;
  name: string;
  /** What its button says. */
  save: string;
  onBack: () => void;
  onMade: (subject: Subject) => void;
}) {
  const { kind, onBack, onMade } = props;
  const { add, save, reload } = useSubjects(false);
  const id = useId();
  const [name, setName] = useState(props.name);
  const [thing, setThing] = useState<Thing>("organization");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The same for each try, so that an answer that was lost makes no second record. */
  const [firstKey] = useState(() => {
    const before = lost.get(kind);
    return before?.name === props.name ? before.key : newId();
  });
  const key = useRef(firstKey);
  const form = useRef<HTMLFormElement>(null);
  /** An answer after the form was left tags nothing: the text may be another one by then. */
  const isLeft = useRef(false);
  useEffect(() => {
    isLeft.current = false;
    form.current?.querySelector("input")?.focus();
    return () => {
      isLeft.current = true;
    };
  }, []);
  const make = async () => {
    const content: Content = {
      ...{ kind, thing: kind === "thing" ? thing : null },
      ...{ name: name.trim(), others: [], note: "" },
    };
    if (content.name === "") {
      setError("Write a name first.");
      return;
    }
    setBusy(true);
    const send = () => {
      lost.set(kind, { name: props.name, key: key.current });
      return add(key.current, content);
    };
    try {
      let made = await send();
      if (!isListed(made)) {
        // It was made by an earlier try, and was removed or merged since.
        key.current = newId();
        made = await send();
      }
      // It may have been made by a try before this one, with another name, and be written on since.
      const { others, note } = made;
      if (!isSame(made, { ...content, others, note }))
        made = await save(made.id, made.revision, { ...content, others, note });
      if (lost.get(kind)?.key === key.current) lost.delete(kind);
      if (!isLeft.current) onMade(made);
    } catch (cause) {
      setError(messageFor(codeOf(cause)));
      void reload(); // it may be in the list by now
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      ref={form}
      className="source-picker tag-picker"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) void make();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || isInWord(event.nativeEvent)) return;
        event.preventDefault(); // and the dialog stays
        event.stopPropagation();
        onBack();
      }}
    >
      <h3>{`New ${kind}`}</h3>
      {kind === "thing" && (
        <div className="field">
          <label htmlFor={`${id}-thing`}>What kind of thing</label>
          <select
            id={`${id}-thing`}
            value={thing}
            onChange={(event) => {
              setThing(event.target.value as Thing);
            }}
          >
            {things.map((one) => (
              <option key={one} value={one}>
                {thingLabels[one]}
              </option>
            ))}
          </select>
        </div>
      )}
      <Field
        label="Name"
        hint={
          kind === "person"
            ? "As the index prints it, with the last name first: Avery, Thomas"
            : "As the index prints it"
        }
        dir="auto"
        autoComplete="off"
        maxLength={NAME_MOST}
        value={name}
        error={error}
        onChange={(words) => {
          setName(words);
          setError(null);
        }}
      />
      <div className="actions tag-new">
        <Button onClick={onBack}>Back to the list</Button>
        <Button kind="main" type="submit" busy={busy}>
          {props.save}
        </Button>
      </div>
    </form>
  );
}
