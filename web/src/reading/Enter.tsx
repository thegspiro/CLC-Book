import { useRef, useState } from "react";
import { useAction } from "../action";
import { api } from "../api";
import { messageFor } from "../messages";
import { Button } from "../ui/Button";
import { Field } from "../ui/Field";
import { Notice } from "../ui/Notice";

/** Where a guest types the password. It is shown as it is typed, since it is a few plain words. */
export function Enter({ entered }: { entered: () => void }) {
  const { busy, error, run } = useAction();
  const [password, setPassword] = useState("");
  const [empty, setEmpty] = useState(false);
  const field = useRef<HTMLInputElement>(null);

  const enter = () => {
    if (password.trim() === "") {
      setEmpty(true);
      field.current?.focus();
      return;
    }
    void run(async () => {
      await api.post("/read/enter", { password });
      entered();
    });
  };
  const wrong = error === "bad_guest_password";

  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        enter();
      }}
    >
      <Field
        ref={field}
        label="Guest password"
        hint="Capital letters and dashes do not matter."
        error={empty ? "Type the password first." : wrong ? messageFor(error) : null}
        value={password}
        onChange={(value) => {
          setPassword(value);
          setEmpty(false);
        }}
        maxLength={200}
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
      />
      <div className="actions">
        <Button kind="main" type="submit" busy={busy}>
          Open
        </Button>
      </div>
      {error !== null && !wrong && (
        <Notice tone="error">
          <p>{messageFor(error)}</p>
        </Notice>
      )}
    </form>
  );
}
