import { useId, useLayoutEffect, useRef, useState } from "react";
import { commentMessage } from "../../messages";
import { Button } from "../../ui/Button";
import { Field } from "../../ui/Field";
import { Notice } from "../../ui/Notice";
import { faultsIn, tidyName, tidySaid } from "./comments";
import type { Draft } from "./drafts";

interface Props {
  draft: Draft;
  /** The one that was given last, or "". */
  knownName: string;
  /** The words it is about are no longer in the text. */
  isGone: boolean;
  busy: boolean;
  /** The browser keeps what is typed. */
  isKept: boolean;
  /** The code of why it was not sent. */
  error: string | null;
  /** Goes up each time that the reader asks for the form, which then takes the focus. */
  asked: number;
  change: (what: { said?: string; name?: string }) => void;
  send: (name: string, said: string, aboutWords: boolean) => void;
  cancel: () => void;
  /** The reader is in it. */
  onFocus: () => void;
}

export function CommentForm(props: Props) {
  const { draft, knownName, isGone, busy, isKept, error, asked, change, send, cancel, onFocus } =
    props;
  const { about, said } = draft;
  const name = draft.name ?? knownName;
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const saidField = useRef<HTMLTextAreaElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const [faults, setFaults] = useState<ReturnType<typeof faultsIn>>({ name: null, said: null });

  useLayoutEffect(() => {
    if (asked === 0) return;
    saidField.current?.focus({ preventScroll: true });
    form.current?.scrollIntoView({ block: "start" });
  }, [asked]);
  useLayoutEffect(() => {
    if (isGone || error !== null)
      form.current?.querySelector(".notice-error")?.scrollIntoView({ block: "nearest" });
  }, [isGone, error]);

  const submit = () => {
    if (busy) return;
    const [itsName, itsSaid] = [tidyName(name), tidySaid(said)];
    const found = faultsIn(itsName, itsSaid);
    setFaults(found);
    if (found.said !== null) saidField.current?.focus();
    else if (found.name !== null) nameField.current?.focus();
    else send(itsName, itsSaid, !isGone);
  };

  return (
    <form
      ref={form}
      className="comment-form"
      noValidate
      aria-labelledby={`${id}-title`}
      onFocus={onFocus}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <h2 id={`${id}-title`}>Write a comment</h2>
      {isGone && (
        <Notice tone="error">
          <p>
            The words you chose are no longer in the text, because the page was published again.
            What you typed is still here. Select other words in the text, or send it about the whole
            page.
          </p>
        </Notice>
      )}
      {about === null ? (
        <p>About the whole page</p>
      ) : (
        <div className="comment-about">
          <p>{isGone ? "It was about these words:" : "About these words:"}</p>
          <blockquote className={isGone ? undefined : "comment-about-cut"}>
            {about.words}
          </blockquote>
        </div>
      )}
      <div className="field">
        <label htmlFor={`${id}-said`}>Your comment</label>
        <textarea
          ref={saidField}
          id={`${id}-said`}
          rows={5}
          value={said}
          readOnly={busy}
          aria-invalid={faults.said !== null || undefined}
          aria-describedby={faults.said === null ? undefined : `${id}-help`}
          onChange={(event) => {
            setFaults({ ...faults, said: null });
            change({ said: event.target.value });
          }}
        />
        {faults.said !== null && (
          <p id={`${id}-help`} className="field-error">
            <span role="alert">{faults.said}</span>
          </p>
        )}
      </div>
      <Field
        ref={nameField}
        label="Your name"
        error={faults.name}
        value={name}
        readOnly={busy}
        autoComplete="name"
        onChange={(typed) => {
          setFaults({ ...faults, name: null });
          change({ name: typed });
        }}
      />
      <p>Only the author sees this.</p>
      {!isKept && (
        <Notice tone="attention">
          <p role="alert">
            This browser cannot keep your comment. Copy it before you close or reload the page.
          </p>
        </Notice>
      )}
      {error !== null && !isGone && (
        <Notice tone="error">
          <p>{commentMessage(error)}</p>
        </Notice>
      )}
      <div className="actions">
        <Button kind="main" type="submit" busy={busy}>
          {isGone ? "Send about the whole page" : "Send"}
        </Button>
        <Button busy={busy} onClick={cancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
