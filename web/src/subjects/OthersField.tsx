import { useEffect, useId, useRef, useState } from "react";
import { Field } from "../ui/Field";
import { emptyOther, type TypedOther } from "./form";

interface Props {
  others: TypedOther[];
  /** Whether each has room for what is printed instead of it. */
  hasStandIns: boolean;
  /** What is wrong, by field. */
  problems: ReadonlyMap<string, string>;
  onChange: (others: TypedOther[]) => void;
}

/** What else it is called, and which of these the index is to have. */
export function OthersField({ others, hasStandIns, problems, onChange }: Props) {
  const id = useId();
  // There is always one to type in, which counts only when something is in it.
  const [blank, setBlank] = useState(emptyOther);
  const shown = others.length > 0 ? others : [blank];
  const box = useRef<HTMLFieldSetElement>(null);
  // Where the focus goes when the names have changed, as what had it may be gone.
  const [wanted, setWanted] = useState<{ id: string } | null>(null);
  useEffect(() => {
    if (wanted === null) return;
    box.current?.querySelector<HTMLElement>(`[data-field="other-${wanted.id}"]`)?.focus();
  }, [wanted]);

  const put = (other: TypedOther) => {
    onChange(shown.map((one) => (one.id === other.id ? other : one)));
  };
  const add = () => {
    const other = emptyOther();
    setWanted({ id: other.id });
    onChange([...shown, other]);
  };
  const remove = (index: number) => {
    const rest = shown.filter((_, at) => at !== index);
    const next = rest[index] ?? rest[index - 1] ?? emptyOther();
    if (rest.length === 0) setBlank(next);
    setWanted({ id: next.id });
    onChange(rest);
  };
  const error = problems.get("others");
  return (
    <fieldset
      ref={box}
      className="source-names"
      data-field="others"
      aria-describedby={`${id}-help`}
    >
      <legend>Other names</legend>
      <div className="source-name-rows">
        <p id={`${id}-help`} className={error === undefined ? "quiet" : "field-error"}>
          {error === undefined ? (
            <>
              Such as a nickname, or a name from before a wedding. A pointer in the index is a line
              such as “Tom, see Avery, Thomas”.
              {hasStandIns &&
                " A stand-in is what readers see instead of the other name. Without one it prints as it is, and Export tells you."}
            </>
          ) : (
            <span role="alert">{error}</span>
          )}
        </p>
        {shown.map((other, index) => (
          <div
            key={other.id}
            className="source-name"
            {...(shown.length > 1 && {
              role: "group",
              "aria-label": `Other name ${index + 1} of ${shown.length}`,
            })}
          >
            <Field
              label="Other name"
              value={other.name}
              error={problems.get(`other-${other.id}`) ?? null}
              autoComplete="off"
              dir="auto"
              data-field={`other-${other.id}`}
              onChange={(name) => {
                put({ ...other, name });
              }}
            />
            {hasStandIns && (
              <Field
                label="Stand-in"
                value={other.published}
                error={problems.get(`stand-in-${other.id}`) ?? null}
                autoComplete="off"
                dir="auto"
                data-field={`stand-in-${other.id}`}
                onChange={(published) => {
                  put({ ...other, published });
                }}
              />
            )}
            <div className="source-name-tools">
              <label className="tick">
                <input
                  type="checkbox"
                  checked={other.points}
                  onChange={(event) => {
                    put({ ...other, points: event.target.checked });
                  }}
                />
                Print a pointer to it in the index
              </label>
              {(shown.length > 1 || other.name !== "") && (
                <button
                  type="button"
                  className="link-button"
                  onClick={() => {
                    remove(index);
                  }}
                >
                  Remove <span className="sr-only">{other.name.trim() || "this name"}</span>
                </button>
              )}
            </div>
          </div>
        ))}
        <button type="button" className="link-button" onClick={add}>
          Add another name
        </button>
      </div>
    </fieldset>
  );
}
