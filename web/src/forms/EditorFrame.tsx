/** A form with its bar to save it, and the question when it was changed in two places. */

import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
import type { Editor } from "./useEditor";

interface Props {
  editor: Editor;
  /** Whether another window has unsaved words for the same. */
  isElsewhere: boolean;
  /** Why it was not saved, if it was not. */
  alarm: string | null;
  /** Whether something else says that aloud already. */
  isCalm: boolean;
  /** The question when it was changed in two places. */
  changed: string;
  children: ReactNode;
  /** Before the form, or beside it where there is room. */
  before?: ReactNode;
  /** Beside the form, or below it where there is no room. */
  beside?: ReactNode;
  below?: ReactNode;
}

export function EditorFrame(props: Props) {
  const { editor, isElsewhere, alarm, isCalm, changed, children, before, beside, below } = props;
  const { box, submit, busy, isChanged, bringBack, choice } = editor;
  const id = useId();
  const bar = useSaveBar();
  const said = alarm ?? editor.said;
  return (
    <div
      className="source-editor"
      onKeyDown={(event) => {
        if (event.key.toLowerCase() !== "s" || !(event.ctrlKey || event.metaKey)) return;
        event.preventDefault(); // or the browser would save the page as a file
        submit();
      }}
    >
      <div className="source-columns">
        {before}
        <form
          ref={box}
          id={`${id}-form`}
          className="source-form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
          onKeyDown={(event) => {
            // In a form of many fields it is pressed to get to the next one, not to be done.
            if (event.key === "Enter" && event.target instanceof HTMLInputElement)
              event.preventDefault();
          }}
        >
          {children}
        </form>
        {beside}
      </div>
      {below}
      <div ref={bar} className="source-save-bar">
        {said !== null && (
          <p className="source-save-bar-words" role={isCalm ? "status" : "alert"}>
            {alarm !== null && <Icon name="attention" />}
            <span>{said}</span>
            {alarm === null && bringBack !== null && (
              <button type="button" className="link-button" onClick={bringBack}>
                Bring mine back
              </button>
            )}
          </p>
        )}
        <div className="source-save-bar-line">
          <Button kind="main" type="submit" form={`${id}-form`} busy={busy}>
            Save
          </Button>
          {isChanged && !busy && <Button onClick={editor.discard}>Discard changes</Button>}
          <SaveWords {...{ editor, isElsewhere }} />
        </div>
      </div>
      {choice !== null && <Choose title={changed} {...choice} />}
    </div>
  );
}

/** Tells the page how high the bar is, so that nothing goes under it when it gets the focus. */
function useSaveBar() {
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = bar.current;
    if (element === null) return;
    const { style } = document.documentElement;
    const measure = () => {
      style.setProperty("--save-bar", `${element.offsetHeight}px`);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => {
      observer.disconnect();
      style.removeProperty("--save-bar");
    };
  }, []);
  return bar;
}

function SaveWords({ editor, isElsewhere }: Pick<Props, "editor" | "isElsewhere">) {
  const { busy, isNew, isChanged, isBehind, isKept } = editor;
  const more = isBehind
    ? "It was changed in another place since"
    : isKept
      ? "What you typed is kept in this browser"
      : "This browser cannot keep it, so save before you leave";
  return (
    <span className="save-state" role="status">
      {busy ? (
        "Saving…"
      ) : isChanged ? (
        <span className="save-state-words">
          <span>Not saved yet</span>
          <span className="save-state-more">{more}</span>
        </span>
      ) : (
        <>
          {!isNew && <Icon name="check" />}
          <span className="save-state-words">
            {!isNew && <span>All changes saved</span>}
            {isElsewhere && (
              <span className="save-state-more">
                {isNew
                  ? "What you began is open in another window"
                  : "Another window has changes that are not saved yet"}
              </span>
            )}
          </span>
        </>
      )}
    </span>
  );
}

const orNothing = (words: string) => (words === "" ? <i>nothing</i> : words);

/** Two windows have changed the same. Neither is lost before someone has chosen. */
export function Choose(props: { title: string } & NonNullable<Editor["choice"]>) {
  const { title, differences, onKeep, onTake, onClose } = props;
  return (
    <Dialog title={title} onClose={onClose}>
      <p>
        While you were typing, it was saved in another window or by someone else. Which is right?
      </p>
      <dl className="source-facts source-choose">
        {differences.map(({ label, one, other }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd dir="auto">
              <span className="quiet">Yours:</span> {orNothing(one)}
            </dd>
            <dd dir="auto">
              <span className="quiet">The other:</span> {orNothing(other)}
            </dd>
          </div>
        ))}
      </dl>
      <div className="actions">
        <Button onClick={onTake}>Take the other</Button>
        <Button kind="main" data-focus="" onClick={onKeep}>
          Keep mine
        </Button>
      </div>
    </Dialog>
  );
}
