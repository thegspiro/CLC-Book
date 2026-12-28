import { useId, useRef, useState, type SubmitEvent } from "react";
import { messages } from "../messages";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Field } from "../ui/Field";
import { isTooLong, tidy } from "./title";

/** What to add, in words: "Add chapter", "Add page before the chapters". */
export interface Adding {
  what: string;
  hint: string;
  /** For a section: what it can go into, and what is chosen at first. */
  holders?: { id: number; name: string }[];
  holder?: number;
}

export function AddForm(props: {
  adding: Adding;
  /** Why it was not added, if it was not. */
  error: string | null;
  /** Whether it was added. `typedOn` tells whether any key was pressed since. */
  onAdd: (title: string, holder: number | undefined, typedOn: () => boolean) => Promise<boolean>;
  onClose: () => void;
}) {
  const { adding, error, onAdd, onClose } = props;
  const { what, hint, holders } = adding;
  const id = useId();
  const [title, setTitle] = useState("");
  const [holder, setHolder] = useState(adding.holder);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const typed = useRef(false);

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (busy) return;
    const words = tidy(title);
    setFailed(false);
    if (words === "") {
      setRefused("Give it a title first.");
      return;
    }
    if (isTooLong(words)) {
      setRefused(messages.bad_title);
      return;
    }
    setBusy(true);
    typed.current = false;
    const added = await onAdd(words, holder, () => typed.current);
    setBusy(false);
    setFailed(!added);
  };
  return (
    <Dialog title={`Add ${what}`} onClose={onClose}>
      <form onSubmit={(event) => void submit(event)}>
        <Field
          label="Title"
          hint={hint}
          error={refused ?? (failed ? error : null)}
          value={title}
          autoComplete="off"
          dir="auto"
          readOnly={busy}
          onKeyDown={() => {
            typed.current = true;
          }}
          data-focus
          onChange={(words) => {
            setTitle(words);
            setRefused(null);
          }}
        />
        {holders !== undefined && (
          <div className="field">
            <label htmlFor={`${id}-in`}>In</label>
            <select
              id={`${id}-in`}
              value={holder}
              onChange={(event) => {
                setHolder(Number(event.target.value));
              }}
            >
              {holders.map((one) => (
                <option key={one.id} value={one.id}>
                  {one.name}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="actions">
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="main" type="submit" busy={busy}>
            Add {what}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
