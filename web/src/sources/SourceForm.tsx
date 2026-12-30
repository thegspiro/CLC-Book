import { useEffect, useId, useRef, useState } from "react";
import { Field } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { address, tidy, without, type Form } from "./form";
import { dateWords, parseDate } from "./formatter";
import {
  alsoKept,
  fieldLabels,
  isDateField,
  isNameField,
  kinds,
  rarer,
  type FieldLook,
} from "./kinds";
import { NamesField } from "./NamesField";
import type { Content, FieldName, Kind } from "./types";
import { valueWords } from "./words";

export const alwaysListed = "List it even if it is not cited";

interface Props {
  form: Form;
  onChange: (form: Form) => void;
  /** What the form makes, for what is filled in and not shown. */
  content: Content;
  /** What is wrong, by field, once someone has tried to save it. */
  problems: ReadonlyMap<string, string>;
  /** Where to go, as something is wrong there. A new one each time. */
  wrong: { field: string } | null;
  /** Without what is only for the library: the notes, and whether it is always listed. */
  isBare?: boolean;
}

/** What to write about a source: first its kind, and then what that kind needs. */
export function SourceForm(props: Props) {
  const { form, onChange, content, problems, wrong, isBare = false } = props;
  const id = useId();
  const kindField = useRef<HTMLSelectElement>(null);
  const { kind } = form;
  const { hint, fields } = kinds[kind];
  const isThere = (field: FieldName) =>
    field in form.text || field in form.names || field in form.dates;
  const more = [...kinds[kind].more, ...rarer(kind, isThere)];
  const isFilled = (looks: FieldLook[], { fields }: Content) =>
    looks.some(({ field }) => fields[field] !== undefined);
  // It opens by itself for what is filled in, and then stays, also while that is taken out.
  const [open, setOpen] = useState<{ kind: Kind; is: boolean }>({
    ...{ kind, is: isFilled(more, content) },
  });
  if (open.kind !== kind) setOpen({ kind, is: open.is || isFilled(more, content) });
  const [went, setWent] = useState(wrong);
  if (went !== wrong) {
    setWent(wrong);
    if (more.some(({ field }) => field === wrong?.field)) setOpen({ kind, is: true });
  }
  const rest = alsoKept(kind, content.fields);
  const shared = { form, onChange, problems };
  return (
    <>
      <div className="field">
        <label htmlFor={`${id}-kind`}>Kind of source</label>
        <span className="source-select">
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
      <div className="source-more-fields">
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
        <section className="source-also-kept" aria-labelledby={`${id}-kept`}>
          <h2 id={`${id}-kept`}>Also kept</h2>
          <p className="quiet">
            This kind of source does not use these, so they are not printed. They are kept in case
            you change the kind back.
          </p>
          <dl className="source-facts">
            {rest.map((field) => (
              <div key={field}>
                <dt>{fieldLabels[field]}</dt>
                <dd dir="auto">{valueWords(field, content.fields)}</dd>
                {problems.has(field) && (
                  <dd id={`${id}-${field}`} className="field-error">
                    {problems.get(field)}
                  </dd>
                )}
                <dd>
                  <button
                    type="button"
                    className="link-button"
                    data-field={field}
                    aria-describedby={problems.has(field) ? `${id}-${field}` : undefined}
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
      {!isBare && (
        <>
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
            <p id={`${id}-listed`} className="quiet source-tick-about">
              The bibliography has the sources that your footnotes use. This one is then always in
              it.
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
      )}
    </>
  );
}

function OneField(props: Omit<Props, "content" | "wrong" | "isBare"> & { look: FieldLook }) {
  const { look, form, onChange, problems } = props;
  const { field, label, hint, short } = look;
  const className = short ? "source-half" : "source-whole";
  if (isNameField(field))
    return (
      <div className={className}>
        <NamesField
          {...{ field, label }}
          names={form.names[field] ?? []}
          error={problems.get(field) ?? null}
          onChange={(names) => {
            onChange({ ...form, names: { ...form.names, [field]: names } });
          }}
        />
      </div>
    );
  if (isDateField(field)) {
    const typed = form.dates[field] ?? "";
    const read = understood(typed);
    return (
      <div className={className}>
        <Field
          label={label}
          hint={read ?? hint}
          error={problems.get(field) ?? null}
          value={typed}
          autoComplete="off"
          data-field={field}
          onChange={(words) => {
            onChange({ ...form, dates: { ...form.dates, [field]: words } });
          }}
        />
        <Said words={read ?? ""} />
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
function understood(typed: string): string | undefined {
  const date = parseDate(tidy(typed));
  if (date === null) return undefined;
  return "literal" in date
    ? "This is not a date that can be read, so it is printed as you typed it."
    : `Read as ${dateWords(date)}`;
}

/** A pause in typing, so that not every letter is spoken over. */
const PAUSE_MS = 800;

/** Says it aloud when it has changed, and not what was there from the beginning. */
function Said({ words }: { words: string }) {
  const [said, setSaid] = useState("");
  const last = useRef(words);
  useEffect(() => {
    if (last.current === words) return;
    const pause = setTimeout(() => {
      last.current = words;
      setSaid(words);
    }, PAUSE_MS);
    return () => {
      clearTimeout(pause);
    };
  }, [words]);
  return (
    <p className="sr-only" aria-live="polite">
      {said}
    </p>
  );
}
