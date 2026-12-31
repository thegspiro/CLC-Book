import { useEffect, useId, useRef, useState } from "react";
import { useAction } from "../action";
import { api, apiFor } from "../api";
import { isUnanswered, sharingMessage } from "../messages";
import { codeOf, useMe } from "../session";
import { Button } from "../ui/Button";
import { Field } from "../ui/Field";
import { Notice } from "../ui/Notice";
import { useOnce } from "../useOnce";
import { Copy } from "./Copy";

interface Made {
  label: string;
  password: string;
}

/** The button for another password, then its form, then the password, which is shown once. */
export function NewPassword({ added }: { added: () => void }) {
  const [stage, setStage] = useState<"closed" | "form" | Made>("closed");
  const button = useRef<HTMLSpanElement>(null);
  // Not when the screen opens, but when the form or the password goes away again.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (stage === "closed" && wasOpen.current) button.current?.querySelector("button")?.focus();
    wasOpen.current = stage !== "closed";
  }, [stage]);
  const close = () => {
    setStage("closed");
  };
  if (stage === "closed")
    return (
      <span ref={button}>
        <Button
          onClick={() => {
            setStage("form");
          }}
        >
          Add a password
        </Button>
      </span>
    );
  if (stage === "form")
    return (
      <PasswordForm
        close={close}
        made={(one) => {
          setStage(one);
          added();
        }}
        mayBeMade={added}
      />
    );
  return <Once {...stage} close={close} />;
}

/** Which field each of these is about. */
const fieldOf: Record<string, "label" | "password"> = {
  invalid_label: "label",
  password_too_short: "password",
  password_taken: "password",
};

function PasswordForm(props: {
  close: () => void;
  made: (one: Made) => void;
  /** No answer came, so the list tells. */
  mayBeMade: () => void;
}) {
  const { close, made, mayBeMade } = props;
  const { user_key } = useMe();
  const [label, setLabel] = useState("");
  const [password, setPassword] = useState("");
  const typed = useRef(false);
  const labelField = useRef<HTMLInputElement>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  const suggesting = useAction();
  const adding = useAction();
  const id = useId();

  const suggest = () => {
    typed.current = false;
    return suggesting.run(async () => {
      const answer = await api.get<{ password: string }>("/sharing/passwords/suggestion");
      // What the person has typed meanwhile is what they want.
      if (!typed.current) setPassword(answer.password);
    });
  };
  useOnce(() => {
    labelField.current?.focus();
    void suggest();
  });
  const wrong = adding.error === null ? undefined : fieldOf[adding.error];
  const { error } = adding;
  useEffect(() => {
    const field = error === null ? undefined : fieldOf[error];
    if (field === "label") labelField.current?.focus();
    if (field === "password") passwordField.current?.focus();
  }, [error]);

  const add = () =>
    void adding.run(async () => {
      try {
        await apiFor(user_key).post("/sharing/passwords", { label, password });
      } catch (cause) {
        if (isUnanswered(codeOf(cause))) mayBeMade();
        throw cause;
      }
      made({ label: label.trim(), password });
    });
  return (
    <form
      className="share-form"
      aria-labelledby={id}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (!adding.busy) add();
      }}
    >
      <h3 id={id}>Add a password</h3>
      <Field
        ref={labelField}
        label="Who it is for"
        hint="Only you see this, to tell your passwords apart."
        error={wrong === "label" && error !== null ? sharingMessage(error) : null}
        value={label}
        onChange={(value) => {
          setLabel(value);
          adding.clear();
        }}
        autoComplete="off"
      />
      <Field
        ref={passwordField}
        label="Password"
        hint="Take this one, or type your own with at least 12 characters. Capital letters and dashes do not matter."
        error={wrong === "password" && error !== null ? sharingMessage(error) : null}
        value={password}
        onChange={(value) => {
          typed.current = true;
          setPassword(value);
          adding.clear();
        }}
        maxLength={200}
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
      />
      <div className="actions">
        <Button
          busy={suggesting.busy}
          onClick={() => {
            adding.clear();
            void suggest();
          }}
        >
          Another one
        </Button>
        <Button kind="main" type="submit" busy={adding.busy}>
          Add
        </Button>
        <Button onClick={close}>Not now</Button>
      </div>
      {suggesting.error !== null && (
        <Notice tone="error">
          <p>
            No password could be suggested. {sharingMessage(suggesting.error)} You can also type
            your own.
          </p>
        </Notice>
      )}
      {error !== null && wrong === undefined && (
        <Notice tone="error">
          <p>
            {isUnanswered(error)
              ? "No answer came, so it is not known whether the password was added. If it is in the list above, it works."
              : sharingMessage(error)}
          </p>
        </Notice>
      )}
    </form>
  );
}

function Once({ label, password, close }: Made & { close: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const id = useId();
  return (
    <section className="share-form" aria-labelledby={id}>
      <h3 id={id} ref={heading} tabIndex={-1}>
        The password for “{label}”
      </h3>
      <p>
        It is shown only now. Copy it or write it down, since nobody can look it up later, not even
        you.
      </p>
      <p className="code-box">{password}</p>
      <div className="actions">
        <Copy text={password}>Copy</Copy>
        <Button kind="main" onClick={close}>
          Done
        </Button>
      </div>
    </section>
  );
}
