/** Where in a source: a page, or a time in a recording, a chapter, and the like. */

import { useState } from "react";
import type { Locator, LocatorType } from "../../../../citations/src/types.ts";
import { Icon } from "../../ui/Icon";
import type { Stored } from "../sent";
import { useTyped } from "../useTyped";
import { PLACE_LENGTH } from "./shape";

const names: Record<LocatorType, string> = {
  ...{ page: "Page", time: "Time", chapter: "Chapter", section: "Section" },
  ...{ number: "Number", volume: "Volume" },
};
const examples: Partial<Record<LocatorType, string>> = {
  page: "Such as 12 or 45–47",
  time: "Such as 12:34 in a recording",
};

interface Props {
  value: Locator | null;
  editable: boolean;
  /** At every key, with the visit it was in, and for another kind of place without one. */
  onChange: (place: Locator | null, visit?: number) => Stored;
}

export function PlaceField({ value, editable, onChange }: Props) {
  const [type, setType] = useState<LocatorType>(value?.type ?? "page");
  // Such as after undo. While nothing is typed yet, only the field knows what it is to be.
  // Only when that is new: the text tells of what was done here a moment later.
  const [known, setKnown] = useState(value);
  if (known !== value) {
    setKnown(value);
    if (value !== null && value.type !== known?.type) setType(value.type);
  }
  const typed = useTyped(value?.value ?? "", (words, visit) =>
    onChange(words.trim() === "" ? null : { type, value: words }, visit),
  );
  const example = editable && value === null ? examples[type] : undefined;
  return (
    <div className="note-place">
      <span className="note-place-kind">
        <select
          aria-label="Kind of place"
          disabled={!editable}
          value={type}
          onChange={(event) => {
            const chosen = event.target.value as LocatorType;
            setType(chosen);
            // What is in the field, as the text may tell of it only in a moment.
            if (typed.value.trim() !== "") onChange({ type: chosen, value: typed.value });
          }}
        >
          {Object.entries(names).map(([kind, name]) => (
            <option key={kind} value={kind}>
              {name}
            </option>
          ))}
        </select>
        <Icon name="down" />
      </span>
      <input
        {...typed}
        type="text"
        aria-label={names[type]}
        aria-describedby={example === undefined ? undefined : `${typed.id}-example`}
        autoComplete="off"
        dir="auto"
        maxLength={PLACE_LENGTH}
        readOnly={!editable}
      />
      {example !== undefined && (
        <p id={`${typed.id}-example`} className="quiet">
          {example}
        </p>
      )}
    </div>
  );
}
