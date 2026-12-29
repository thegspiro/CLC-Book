import { isInWord } from "../held";
import type { Stored } from "./sent";
import { useTyped } from "./useTyped";

interface Props {
  label: string;
  /** Under it, to say what it is for. */
  help?: string;
  value: string;
  rows: number;
  /** The most letters that the server takes. */
  limit: number;
  editable: boolean;
  /** The private mark that it belongs to, to find it by. */
  mark?: string;
  /** At every key. Each time the person comes to the field is another visit. */
  onChange: (words: string, visit: number) => Stored;
  /** Escape was pressed. */
  onLeave?: () => void;
}

/** A note that is part of the text or of the outline. For another one, give it another key. */
export function NoteField(props: Props) {
  const { label, help, value, rows, limit, editable, mark, onChange, onLeave } = props;
  const typed = useTyped(value, onChange);
  const { id } = typed;
  return (
    <div className="about-note">
      <label htmlFor={id}>{label}</label>
      <textarea
        {...typed}
        data-mark-note={mark}
        rows={rows}
        maxLength={limit}
        dir="auto"
        readOnly={!editable}
        aria-describedby={help === undefined ? undefined : `${id}-help`}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || onLeave === undefined || isInWord(event.nativeEvent))
            return;
          event.stopPropagation();
          onLeave();
        }}
      />
      {help !== undefined && (
        <p id={`${id}-help`} className="quiet">
          {help}
        </p>
      )}
    </div>
  );
}
