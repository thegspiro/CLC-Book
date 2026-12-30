import { useId, useRef } from "react";
import { tidy } from "../sources/form";
import { Field } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { storyLabels } from "./facts";
import { FactsField } from "./FactsField";
import { hasStandIns, type Form } from "./form";
import { OthersField } from "./OthersField";
import { things, type Thing } from "./types";
import { kindLabels, thingLabels, turned } from "./words";

interface Props {
  form: Form;
  onChange: (form: Form) => void;
  /** What is wrong, by field, once someone has tried to save it. */
  problems: ReadonlyMap<string, string>;
  /** Asks for the source of the fact with this id. */
  onSource: (fact: string) => void;
}

/** What to write about a person, a place, or a thing. */
export function SubjectForm({ form, onChange, problems, onSource }: Props) {
  const id = useId();
  const { kind, thing, name, published, others, facts, story, note } = form;
  const setKind = (value: string) => {
    const as = things.find((one): one is Thing => one === value);
    if (as !== undefined) onChange({ ...form, kind: "thing", thing: as });
    else onChange({ ...form, kind: value === "place" ? "place" : "person", thing: null });
  };
  return (
    <>
      <div className="field">
        <label htmlFor={`${id}-kind`}>Kind</label>
        <span className="source-select">
          <select
            id={`${id}-kind`}
            value={thing ?? kind}
            onChange={(event) => {
              setKind(event.target.value);
            }}
          >
            <option value="person">{kindLabels.person}</option>
            <option value="place">{kindLabels.place}</option>
            <optgroup label={kindLabels.thing}>
              {things.map((one) => (
                <option key={one} value={one}>
                  {thingLabels[one]}
                </option>
              ))}
            </optgroup>
          </select>
          <Icon name="down" />
        </span>
      </div>
      <NameField
        label="Name"
        hint={
          kind === "person"
            ? "The index prints it as it is here, so the last name comes first, as in “Avery, Thomas”."
            : "The index prints it as it is here."
        }
        field="name"
        isPerson={kind === "person"}
        {...{ name, problems }}
        onChange={(name) => {
          onChange({ ...form, name });
        }}
      />
      {kind === "person" && (
        <NameField
          label="Published name"
          hint="If readers should see another name, write it here, as in “Hale, Bertram”. A PDF or Word file with published names has it wherever this person is tagged. Your own text keeps the real name."
          field="published"
          isPerson
          {...{ name: published, problems }}
          onChange={(published) => {
            onChange({ ...form, published });
          }}
        />
      )}
      <OthersField
        {...{ others, problems }}
        hasStandIns={hasStandIns(form)}
        onChange={(others) => {
          onChange({ ...form, others });
        }}
      />
      <FactsField
        {...{ kind, facts, problems, onSource }}
        onChange={(facts) => {
          onChange({ ...form, facts });
        }}
      />
      <div className="field">
        <label htmlFor={`${id}-story`}>{storyLabels[kind]}</label>
        <textarea
          id={`${id}-story`}
          data-field="story"
          rows={story.length > 200 ? 14 : 3}
          dir="auto"
          aria-describedby={`${id}-story-help`}
          aria-invalid={problems.has("story") || undefined}
          value={story}
          onChange={(event) => {
            onChange({ ...form, story: event.target.value });
          }}
        />
        <p id={`${id}-story-help`} className={problems.has("story") ? "field-error" : "quiet"}>
          {problems.get("story") ??
            "There is room for about 100,000 characters. It is only for you, and never printed."}
        </p>
      </div>
      <div className="field">
        <label htmlFor={`${id}-note`}>Private notes</label>
        <textarea
          id={`${id}-note`}
          data-field="note"
          rows={5}
          dir="auto"
          aria-describedby={`${id}-note-help`}
          aria-invalid={problems.has("note") || undefined}
          value={note}
          onChange={(event) => {
            onChange({ ...form, note: event.target.value });
          }}
        />
        <p id={`${id}-note-help`} className={problems.has("note") ? "field-error" : "quiet"}>
          {problems.get("note") ?? "They are never printed."}
        </p>
      </div>
    </>
  );
}

/** A name, and the way to put the last one first if it is that of a person. */
function NameField(props: {
  label: string;
  hint: string;
  field: string;
  name: string;
  isPerson: boolean;
  problems: ReadonlyMap<string, string>;
  onChange: (name: string) => void;
}) {
  const { label, hint, field, name, isPerson, problems, onChange } = props;
  const box = useRef<HTMLDivElement>(null);
  const typed = tidy(name);
  const better = isPerson ? turned(typed) : typed;
  return (
    <div ref={box}>
      <Field
        {...{ label, hint }}
        error={problems.get(field) ?? null}
        value={name}
        autoComplete="off"
        dir="auto"
        data-field={field}
        onChange={onChange}
      />
      {better !== typed && (
        <button
          type="button"
          className="link-button subject-turn"
          onClick={() => {
            onChange(better);
            box.current?.querySelector("input")?.focus(); // this button goes away
          }}
        >
          Write it as “{better}”
        </button>
      )}
    </div>
  );
}
