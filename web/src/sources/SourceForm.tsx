import { useId, useRef, useState } from "react";
import { Field } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { address, tidy, without, type Form, type ParseDate } from "./form";
import { alsoKept, fieldLabels, isDateField, isNameField, kinds, type FieldLook } from "./kinds";
import { NamesField } from "./NamesField";
import type { Content, Kind } from "./types";
import { dateWords, valueWords } from "./words";

export const alwaysListed = "List it even if it is not cited";

interface Props {
  form: Form;
  onChange: (form: Form) => void;
  /** What the form makes, for what is filled in and not shown. */
  content: Content;
  /** Undefined until the formatter is there, or without it. */
  parseDate: ParseDate | undefined;
  /** What is wrong, by field, once someone has tried to save it. */
  problems: ReadonlyMap<string, string>;
}

/** What to write about a source: first its kind, and then what that kind needs. */
export function SourceForm({ form, onChange, content, parseDate, problems }: Props) {
  const id = useId();
  const kindField = useRef<HTMLSelectElement>(null);
  const { kind } = form;
  const { hint, fields, more } = kinds[kind];
  const isFilled = (looks: FieldLook[], { fields }: Content) =>
    looks.some(({ field }) => fields[field] !== undefined);
  // It opens by itself for what is filled in, and then stays, also while that is taken out.
  const [open, setOpen] = useState<{ kind: Kind; is: boolean }>({
    ...{ kind, is: isFilled(more, content) },
  });
  if (open.kind !== kind) setOpen({ kind, is: open.is || isFilled(more, content) });
  const rest = alsoKept(kind, content.fields);
  const shared = { form, onChange, parseDate, problems };
  return (
    <>
      <div className="field">
        <label htmlFor={`${id}-kind`}>Kind of source</label>
        <span className="select">
          <select
            ref={kindField}
            id={`${id}-kind`}
            aria-describedby={`${id}-kind-help`}
            value={kind}
            onChange={(event) => {
              onChange({ ...form, kind: event.target.value as Kind });
            }}
          >
            {Object.entries(kinds).map(([value, { label }]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <Icon name="down" />
        </span>
        <p id={`${id}-kind-help`} className="quiet">
          {hint}
        </p>
      </div>
      <div className="source-fields">
        {fields.map((look) => (
          <OneField key={look.field} look={look} {...shared} />
        ))}
      </div>
      <div className="more-fields">
        <button
          type="button"
          className="below-open"
          aria-expanded={open.is}
          onClick={() => {
            setOpen({ kind, is: !open.is });
          }}
        >
          More
          <Icon name={open.is ? "down" : "right"} />
        </button>
        {open.is && (
          <div className="source-fields">
            {more.map((look) => (
              <OneField key={look.field} look={look} {...shared} />
            ))}
          </div>
        )}
      </div>
      {rest.length > 0 && (
        <section className="also-kept" aria-labelledby={`${id}-kept`}>
          <h2 id={`${id}-kept`}>Also kept</h2>
          <p className="quiet">
            You filled these in for another kind of source. They are kept in case you change it
            back, and some are still printed. Take out what you do not want.
          </p>
          <dl className="facts">
            {rest.map((field) => (
              <div key={field}>
                <dt>{fieldLabels[field]}</dt>
                <dd dir="auto">{valueWords(field, content.fields)}</dd>
                <dd>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => {
                      onChange(without(form, field));
                      kindField.current?.focus(); // this button goes away
                    }}
                  >
                    Take out <span className="sr-only">{fieldLabels[field]}</span>
                  </button>
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}
      <div>
        <label className="tick">
          <input
            type="checkbox"
            checked={form.always_listed}
            aria-describedby={`${id}-listed`}
            onChange={(event) => {
              onChange({ ...form, always_listed: event.target.checked });
            }}
          />
          {alwaysListed}
        </label>
        <p id={`${id}-listed`} className="quiet tick-about">
          The bibliography has the sources that your footnotes use. This one is then always in it.
        </p>
      </div>
      <div className="field">
        <label htmlFor={`${id}-note`}>Notes to yourself</label>
        <textarea
          id={`${id}-note`}
          data-field="note"
          rows={4}
          dir="auto"
          aria-describedby={`${id}-note-help`}
          aria-invalid={problems.has("note") || undefined}
          value={form.note}
          onChange={(event) => {
            onChange({ ...form, note: event.target.value });
          }}
        />
        <p id={`${id}-note-help`} className={problems.has("note") ? "field-error" : "quiet"}>
          {problems.get("note") ?? "Such as where you found it. They are never printed."}
        </p>
      </div>
    </>
  );
}

function OneField(props: Omit<Props, "content"> & { look: FieldLook }) {
  const { look, form, onChange, parseDate, problems } = props;
  const { field, label, hint, short } = look;
  const className = short ? "half" : "whole";
  if (isNameField(field))
    return (
      <div className={className}>
        <NamesField
          {...{ field, label }}
          names={form.names[field] ?? []}
          onChange={(names) => {
            onChange({ ...form, names: { ...form.names, [field]: names } });
          }}
        />
      </div>
    );
  if (isDateField(field)) {
    const typed = form.dates[field] ?? "";
    return (
      <div className={className}>
        <Field
          label={label}
          hint={understood(typed, parseDate) ?? hint}
          value={typed}
          autoComplete="off"
          data-field={field}
          onChange={(words) => {
            onChange({ ...form, dates: { ...form.dates, [field]: words } });
          }}
        />
      </div>
    );
  }
  const change = (words: string) => {
    onChange({ ...form, text: { ...form.text, [field]: words } });
  };
  const typed = form.text[field] ?? "";
  const isAddress = field === "URL";
  return (
    <div className={className}>
      <Field
        {...{ label, hint }}
        error={problems.get(field) ?? null}
        value={typed}
        autoComplete="off"
        dir="auto"
        data-field={field}
        {...(isAddress && { inputMode: "url", autoCapitalize: "none", spellCheck: false })}
        onChange={change}
        onBlur={() => {
          if (isAddress && address(typed) !== typed) change(address(typed));
        }}
      />
    </div>
  );
}

/** How a date was read, so that a wrong month is seen at once. */
function understood(typed: string, parse: ParseDate | undefined): string | undefined {
  const date = parse?.(tidy(typed)) ?? null;
  if (date === null) return undefined;
  return "literal" in date
    ? "This is not a date that can be read, so it is printed as you typed it."
    : `Read as ${dateWords(date)}`;
}
