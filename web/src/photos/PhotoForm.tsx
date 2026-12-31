import { useId } from "react";
import { DateField } from "../sources/DateField";
import { Field } from "../ui/Field";
import { CaptionField } from "./CaptionField";
import { labels, type FieldName, type Form } from "./form";
import { PeoplePick, PlacePick } from "./Picks";

interface Props {
  form: Form;
  onChange: (form: Form) => void;
  /** What is wrong, by field, once someone has tried to save it. */
  problems: ReadonlyMap<FieldName, string>;
}

/** What to write about a photo. */
export function PhotoForm({ form, onChange, problems }: Props) {
  const error = (field: FieldName) => problems.get(field) ?? null;
  return (
    <>
      <CaptionField
        value={form.caption}
        error={error("caption")}
        help="It is printed under the photo, wherever the photo is in the book."
        onChange={(caption) => {
          onChange({ ...form, caption });
        }}
      />
      <PeoplePick
        people={form.people}
        error={error("people")}
        onChange={(people) => {
          onChange({ ...form, people });
        }}
      />
      <DetailFields {...{ form, onChange, problems }} />
      <LongField field="permission" rows={2} {...{ form, onChange, problems }}>
        Who allowed you to print it, and when. It is only for you, and never printed.
      </LongField>
      <LongField field="note" rows={4} {...{ form, onChange, problems }}>
        They are never printed.
      </LongField>
    </>
  );
}

/** When and where it was taken, and by whom. */
export function DetailFields({ form, onChange, problems }: Props) {
  return (
    <>
      <DateField
        label={labels.taken}
        hint="A day, a month, or a year: June 1951, or about 1950"
        unread="This is not a date that can be read, so it is kept as you typed it."
        error={problems.get("taken") ?? null}
        value={form.taken}
        data-field="taken"
        onChange={(taken) => {
          onChange({ ...form, taken });
        }}
      />
      <PlacePick
        place={form.place_id}
        onChange={(place_id) => {
          onChange({ ...form, place_id });
        }}
      />
      <Field
        label={labels.credit}
        hint="Who took it or owns it, as it is printed after the caption"
        error={problems.get("credit") ?? null}
        value={form.credit}
        autoComplete="off"
        dir="auto"
        data-field="credit"
        onChange={(credit) => {
          onChange({ ...form, credit });
        }}
      />
    </>
  );
}

function LongField(
  props: Props & { field: "permission" | "note"; rows: number; children: string },
) {
  const { form, onChange, problems, field, rows, children } = props;
  const id = useId();
  const error = problems.get(field);
  return (
    <div className="field">
      <label htmlFor={id}>{labels[field]}</label>
      <textarea
        id={id}
        data-field={field}
        rows={rows}
        dir="auto"
        aria-describedby={`${id}-help`}
        aria-invalid={error !== undefined || undefined}
        value={form[field]}
        onChange={(event) => {
          onChange({ ...form, [field]: event.target.value });
        }}
      />
      <p id={`${id}-help`} className={error === undefined ? "quiet" : "field-error"}>
        {error ?? children}
      </p>
    </div>
  );
}
