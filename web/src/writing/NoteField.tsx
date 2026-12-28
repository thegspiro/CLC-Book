import { useId, useRef, useState } from "react";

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
  onChange: (words: string, visit: number) => void;
  /** Escape was pressed. */
  onLeave?: () => void;
}

let visits = 0;

/** A note that is part of the text or of the outline. For another one, give it another key. */
export function NoteField(props: Props) {
  const { label, help, value, rows, limit, editable, mark, onChange, onLeave } = props;
  const id = useId();
  const [text, setText] = useState(value);
  const field = useRef<HTMLTextAreaElement>(null);
  const visit = useRef(0);
  // What comes from elsewhere, such as undo in the text, but never into what is being typed.
  const [known, setKnown] = useState(value);
  if (known !== value) {
    setKnown(value);
    if (document.activeElement?.id !== id) setText(value);
  }
  return (
    <div className="about-note">
      <label htmlFor={id}>{label}</label>
      <textarea
        ref={field}
        id={id}
        data-mark-note={mark}
        rows={rows}
        maxLength={limit}
        dir="auto"
        readOnly={!editable}
        aria-describedby={help === undefined ? undefined : `${id}-help`}
        value={text}
        onFocus={() => {
          visit.current = ++visits;
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || onLeave === undefined) return;
          event.stopPropagation();
          onLeave();
        }}
        onChange={(event) => {
          setText(event.target.value);
          onChange(event.target.value, visit.current);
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
