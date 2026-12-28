import { useState } from "react";
import { messageFor } from "../messages";
import { codeOf } from "../session";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Field } from "../ui/Field";
import { NOT_SAVED } from "./restore";

/** Asks for the name of a version. What was typed stays until it is kept. */
export function NameDialog(props: {
  title: string;
  name: string;
  onSave: (name: string) => Promise<void>;
  onClose: () => void;
}) {
  const { title, onSave, onClose } = props;
  const [name, setName] = useState(props.name);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await onSave(name.trim());
      onClose();
    } catch (cause) {
      const code = codeOf(cause);
      setError(
        code === NOT_SAVED
          ? "Your last words in this text are not saved yet. Try again when they are."
          : messageFor(name.trim() === "" ? "bad_name" : code),
      );
      setBusy(false);
    }
  };
  return (
    <Dialog title={title} onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) void save();
        }}
      >
        <Field
          label="Name"
          hint="Such as “Before the March review”. Versions with a name are always kept."
          error={error}
          value={name}
          onChange={setName}
          autoComplete="off"
          dir="auto"
          data-focus=""
        />
        <div className="actions">
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="main" type="submit" busy={busy}>
            Save the name
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
