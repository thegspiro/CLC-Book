/** The people of a photo, and its place: found in the list of people and places, or made anew. */

import { useEffect, useRef, useState } from "react";
import { useSingleEnter } from "../held";
import { endIn } from "../subjects/search";
import { useSubjects } from "../subjects/SubjectsProvider";
import type { Subject } from "../subjects/types";
import { spoken, turned } from "../subjects/words";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
import { Finder, Maker } from "../writing/tags/TagDialog";
import type { NameOf } from "./form";

type Kind = "person" | "place";

/** What each is called, as it is said and not as the index has it. */
export function useNames(): NameOf {
  const { subjects } = useSubjects(false);
  return (id) => {
    const subject = subjects && endIn(subjects, id);
    if (!subject) return subjects === null ? "…" : "One that is no longer in the list";
    return subject.kind === "person" ? spoken(subject.name) : subject.name;
  };
}

/** Finds one, or makes a new record for it. */
export function FindOne(props: {
  kind: Kind;
  title: string;
  onPick: (subject: Subject) => void;
  onClose: () => void;
}) {
  const { kind, title, onPick, onClose } = props;
  const { subjects, error, busy, reload } = useSubjects();
  const [typed, setTyped] = useState("");
  const [isMaking, setMaking] = useState(false);
  useSingleEnter(isMaking ? "make" : "find");
  return (
    <Dialog title={title} onClose={onClose}>
      {isMaking ? (
        <Maker
          kind={kind}
          name={kind === "person" ? turned(typed.trim()) : typed.trim()}
          save="Save and add"
          onBack={() => {
            setMaking(false);
          }}
          onMade={onPick}
        />
      ) : (
        <Finder
          {...{ subjects, only: kind, typed, setTyped, busy, onPick, onClose }}
          failed={subjects === null && error !== null && !busy}
          onAgain={() => void reload()}
          onMake={() => {
            setMaking(true);
          }}
        />
      )}
    </Dialog>
  );
}

export function PeoplePick(props: {
  people: readonly number[];
  onChange: (people: number[]) => void;
  /** Those of the photo before, to be added with one press. */
  before?: readonly number[];
  error?: string | null;
  label?: string;
}) {
  const { people, onChange, before = [], error = null, label = "People in this photo" } = props;
  const nameOf = useNames();
  const [asks, setAsks] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  // The button that was pressed is gone, and the keys must not begin again at the top.
  const [gone, setGone] = useState(0);
  useEffect(() => {
    if (gone > 0) box.current?.querySelector<HTMLElement>("[data-add]")?.focus();
  }, [gone]);
  const offered = before.filter((one) => !people.includes(one));
  const add = (more: readonly number[]) => {
    onChange([...people, ...more.filter((one) => !people.includes(one))]);
  };
  /** With a finger or a mouse the cursor stays where it is, and with the keys it moves on. */
  const pressed = (work: () => void) => ({
    onMouseDown: (event: { preventDefault: () => void }) => {
      event.preventDefault();
    },
    onClick: (event: { detail: number }) => {
      work();
      if (event.detail === 0) setGone(gone + 1);
    },
  });
  return (
    <div ref={box} className="field photo-people" role="group" aria-label={label}>
      <span className="photo-label" aria-hidden="true">
        {label}
      </span>
      <div className="photo-names">
        {people.length > 0 && (
          <ul>
            {people.map((one) => (
              <li key={one} className="photo-name">
                <span dir="auto">{nameOf(one)}</span>
                <button
                  type="button"
                  aria-label={`Take out ${nameOf(one)}`}
                  {...pressed(() => {
                    onChange(people.filter((other) => other !== one));
                  })}
                >
                  <Icon name="close" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <button
          type="button"
          className="photo-offer"
          data-add=""
          onClick={() => {
            setAsks(true);
          }}
        >
          {people.length === 0 ? "Add a person" : "Add another"}
        </button>
      </div>
      {offered.length > 0 && (
        <div className="photo-names" role="group" aria-label="As in the photo before">
          <span className="quiet" aria-hidden="true">
            As before:
          </span>
          {offered.length > 1 && (
            <button
              type="button"
              className="photo-offer photo-offer-all"
              {...pressed(() => {
                add(offered);
              })}
            >
              {offered.length === 2 ? "Both" : `All ${offered.length}`}
            </button>
          )}
          {offered.map((one) => (
            <button
              key={one}
              type="button"
              className="photo-offer"
              {...pressed(() => {
                add([one]);
              })}
            >
              <span aria-hidden="true">+</span>
              <span className="sr-only">Add</span> <span dir="auto">{nameOf(one)}</span>
            </button>
          ))}
        </div>
      )}
      {error !== null && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      {asks && (
        <FindOne
          kind="person"
          title="Who is in this photo?"
          onPick={({ id }) => {
            setAsks(false);
            add([id]);
          }}
          onClose={() => {
            setAsks(false);
          }}
        />
      )}
    </div>
  );
}

export function PlacePick(props: {
  place: number | null;
  onChange: (place: number | null) => void;
  help?: string | undefined;
}) {
  const { place, onChange, help } = props;
  const nameOf = useNames();
  const [asks, setAsks] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  return (
    <div ref={box} className="field" role="group" aria-label="Place">
      <span className="photo-label" aria-hidden="true">
        Place
      </span>
      <div className="photo-names">
        {place !== null && (
          <span className="photo-name">
            <span dir="auto">{nameOf(place)}</span>
            <button
              type="button"
              aria-label={`Take out ${nameOf(place)}`}
              onClick={() => {
                onChange(null);
                box.current?.querySelector<HTMLElement>("[data-add]")?.focus();
              }}
            >
              <Icon name="close" />
            </button>
          </span>
        )}
        <button
          type="button"
          className="photo-offer"
          data-add=""
          onClick={() => {
            setAsks(true);
          }}
        >
          {place === null ? "Choose a place" : "Choose another"}
        </button>
      </div>
      {help !== undefined && <p className="quiet">{help}</p>}
      {asks && (
        <FindOne
          kind="place"
          title="Where was it taken?"
          onPick={({ id }) => {
            setAsks(false);
            onChange(id);
          }}
          onClose={() => {
            setAsks(false);
          }}
        />
      )}
    </div>
  );
}
