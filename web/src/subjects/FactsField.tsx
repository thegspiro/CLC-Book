/** What is known of someone or something, each fact in a row that can name its source. */

import { useEffect, useId, useRef, useState } from "react";
import { DateField } from "../sources/DateField";
import { Field } from "../ui/Field";
import { emptyFact, factLooks, factsOf, putIn, type TypedFact } from "./facts";
import { FactSource } from "./FactSource";
import type { FactKind, Kind } from "./types";

interface Props {
  kind: Kind;
  facts: TypedFact[];
  /** What is wrong, by field. */
  problems: ReadonlyMap<string, string>;
  onChange: (facts: TypedFact[]) => void;
  /** Asks for the source of the fact with this id. */
  onSource: (id: string) => void;
}

const unread = "This is not a date that can be read, so it is kept as you typed it.";

export function FactsField({ kind, facts, problems, onChange, onSource }: Props) {
  const id = useId();
  const box = useRef<HTMLFieldSetElement>(null);
  // Where the focus goes when a row has come or gone, as what had it may be gone.
  const [wanted, setWanted] = useState<{ at: string } | null>(null);
  useEffect(() => {
    if (wanted !== null) box.current?.querySelector<HTMLElement>(wanted.at)?.focus();
  }, [wanted]);

  const add = (kind: FactKind) => {
    const fact = emptyFact(kind);
    setWanted({ at: `[data-fact="${fact.id}"] input` });
    onChange(putIn(facts, fact));
  };
  const remove = (index: number) => {
    const rest = facts.filter((_, at) => at !== index);
    const next = rest[index] ?? rest[index - 1];
    setWanted({ at: next === undefined ? "[data-add]" : `[data-fact="${next.id}"] input` });
    onChange(rest);
  };
  const error = problems.get("facts");
  return (
    <fieldset
      ref={box}
      className="source-names"
      data-field="facts"
      aria-describedby={`${id}-help`}
      tabIndex={-1}
    >
      <legend>Facts</legend>
      <div className="source-name-rows">
        <p id={`${id}-help`} className={error === undefined ? "quiet" : "field-error"}>
          {error === undefined ? (
            "Only what you want to keep. A date can be as exact as you know it, such as “May 3, 1901”, “1901”, or “about 1901”."
          ) : (
            <span role="alert">{error}</span>
          )}
        </p>
        {facts.map((fact, index) => {
          const same = facts.filter(({ kind }) => kind === fact.kind);
          const { label } = factLooks[fact.kind];
          return (
            <Row
              key={fact.id}
              {...{ fact, problems }}
              name={
                same.length > 1 ? `${label} ${same.indexOf(fact) + 1} of ${same.length}` : label
              }
              onChange={(next) => {
                onChange(facts.map((one) => (one.id === next.id ? next : one)));
              }}
              onRemove={() => {
                remove(index);
              }}
              onSource={() => {
                onSource(fact.id);
              }}
            />
          );
        })}
        <div className="fact-add" role="group" aria-labelledby={`${id}-add`}>
          <span id={`${id}-add`} className="quiet">
            Add a fact:
          </span>
          {factsOf[kind].map((one) => (
            <button
              key={one}
              type="button"
              className="link-button"
              data-add={one}
              onClick={() => {
                add(one);
              }}
            >
              {factLooks[one].label}
            </button>
          ))}
        </div>
      </div>
    </fieldset>
  );
}

function Row(props: {
  fact: TypedFact;
  /** What it is called beside the others of its kind. */
  name: string;
  problems: ReadonlyMap<string, string>;
  onChange: (fact: TypedFact) => void;
  onRemove: () => void;
  onSource: () => void;
}) {
  const { fact, name, problems, onChange, onRemove, onSource } = props;
  const { label, words, from, to } = factLooks[fact.kind];
  const box = useRef<HTMLDivElement>(null);
  const fieldOf = (part: "words" | "from" | "to" | "pages") => ({
    value: fact[part],
    error: problems.get(`fact-${fact.id}-${part}`) ?? null,
    dir: "auto",
    autoComplete: "off",
    "data-field": `fact-${fact.id}-${part}`,
    onChange: (typed: string) => {
      onChange({ ...fact, [part]: typed });
    },
  });
  const wordsField = <Field label={words} {...fieldOf("words")} />;
  // One that lasts has two dates. Any other has room for what is known beside its date.
  const hasTo = to !== undefined || fact.to !== "" || (fact.was?.to ?? null) !== null;
  return (
    <div ref={box} className="source-name fact" role="group" aria-label={name} data-fact={fact.id}>
      <div className="fact-head">
        <b aria-hidden="true">{label}</b>
        <button type="button" className="link-button" onClick={onRemove}>
          Remove <span className="sr-only">{name}</span>
        </button>
      </div>
      <div className="source-fields">
        {hasTo && <div className="source-whole">{wordsField}</div>}
        <div>
          <DateField label={from} {...{ unread }} isBrief {...fieldOf("from")} />
        </div>
        <div className={hasTo ? undefined : "fact-words"}>
          {hasTo ? (
            <DateField label={to ?? "To"} {...{ unread }} isBrief {...fieldOf("to")} />
          ) : (
            wordsField
          )}
        </div>
      </div>
      {fact.source_id === null ? (
        <button type="button" className="link-button" data-source="" onClick={onSource}>
          Name its source <span className="sr-only">for {name}</span>
        </button>
      ) : (
        <div className="fact-source">
          <p>
            <span className="quiet">Source: </span>
            <FactSource id={fact.source_id} />
          </p>
          <div className="source-fields">
            <Field label="Pages" {...fieldOf("pages")} />
          </div>
          <div className="fact-source-tools">
            <button type="button" className="link-button" data-source="" onClick={onSource}>
              Choose another <span className="sr-only">source for {name}</span>
            </button>
            <button
              type="button"
              className="link-button"
              onClick={() => {
                onChange({ ...fact, source_id: null });
                // This button goes away. The other one stays, with other words.
                box.current?.querySelector<HTMLElement>("input")?.focus();
              }}
            >
              Take it off <span className="sr-only">as the source of {name}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
