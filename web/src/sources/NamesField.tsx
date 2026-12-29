import { useEffect, useRef, useState } from "react";
import { Field } from "../ui/Field";
import { asGroup, emptyName, type TypedName } from "./form";
import type { NameField } from "./types";

interface Props {
  field: NameField;
  label: string;
  names: TypedName[];
  onChange: (names: TypedName[]) => void;
}

const named = (name: TypedName) =>
  (name.group ? name.whole : `${name.first} ${name.last}`).trim() || "this name";

/** The people of one role, in the order in which they are printed. */
export function NamesField({ field, label, names, onChange }: Props) {
  // There is always one to type in, which counts only when something is in it.
  const [blank, setBlank] = useState(emptyName);
  const shown = names.length > 0 ? names : [blank];
  const box = useRef<HTMLFieldSetElement>(null);
  // Where the focus goes when the names have changed, as what had it may be gone.
  const [wanted, setWanted] = useState<{ id: string; what: "input" | "[data-move]" } | null>(null);
  useEffect(() => {
    if (wanted === null) return;
    const row = box.current?.querySelector(`[data-name="${wanted.id}"]`);
    (row?.querySelector<HTMLElement>(wanted.what) ?? row?.querySelector("input"))?.focus();
  }, [wanted]);

  const put = (name: TypedName) => {
    onChange(shown.map((one) => (one.id === name.id ? name : one)));
  };
  const add = () => {
    const name = emptyName();
    setWanted({ id: name.id, what: "input" });
    onChange([...shown, name]);
  };
  const remove = (index: number) => {
    const rest = shown.filter((_, at) => at !== index);
    const next = rest[index] ?? rest[index - 1] ?? emptyName();
    if (rest.length === 0) setBlank(next);
    setWanted({ id: next.id, what: "input" });
    onChange(rest);
  };
  const moveUp = (index: number) => {
    const [before, name] = [shown[index - 1], shown[index]];
    if (before === undefined || name === undefined) return;
    setWanted({ id: name.id, what: "[data-move]" });
    onChange(shown.toSpliced(index - 1, 2, name, before));
  };

  return (
    <fieldset ref={box} className="names" data-field={field}>
      <legend>{label}</legend>
      {shown.map((name, index) => (
        <div
          key={name.id}
          className="name"
          data-name={name.id}
          {...(shown.length > 1 && {
            role: "group",
            "aria-label": `${label}, ${index + 1} of ${shown.length}`,
          })}
        >
          {name.group ? (
            <Field
              label="Name of the church or group"
              value={name.whole}
              autoComplete="off"
              dir="auto"
              onChange={(whole) => {
                put({ ...name, whole });
              }}
            />
          ) : (
            <div className="name-parts">
              <Field
                label="First name"
                value={name.first}
                autoComplete="off"
                dir="auto"
                onChange={(first) => {
                  put({ ...name, first });
                }}
              />
              <Field
                label="Last name"
                value={name.last}
                autoComplete="off"
                dir="auto"
                onChange={(last) => {
                  put({ ...name, last });
                }}
              />
            </div>
          )}
          <div className="name-tools">
            <label className="tick">
              <input
                type="checkbox"
                checked={name.group}
                onChange={(event) => {
                  put(asGroup(name, event.target.checked));
                }}
              />
              A church or group
            </label>
            {index > 0 && (
              <button
                type="button"
                className="link-button"
                data-move=""
                onClick={() => {
                  moveUp(index);
                }}
              >
                Move up <span className="sr-only">{named(name)}</span>
              </button>
            )}
            {shown.length > 1 && (
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  remove(index);
                }}
              >
                Remove <span className="sr-only">{named(name)}</span>
              </button>
            )}
          </div>
        </div>
      ))}
      <button type="button" className="link-button" onClick={add}>
        Add another name <span className="sr-only">under {label}</span>
      </button>
    </fieldset>
  );
}
