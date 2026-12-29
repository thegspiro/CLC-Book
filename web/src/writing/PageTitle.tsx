import { isInWord } from "../held";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { messages } from "../messages";
import { isTooLong, tidy } from "./title";
import { titled } from "./tree";

interface Props {
  title: string;
  editable: boolean;
  /** What it is, such as "chapter". */
  kind: string;
  onRename: (title: string) => void;
  /** Whether there is something in the field that is not saved. */
  onTyping: (isTyping: boolean) => void;
  /** Enter was pressed. */
  onDone: () => void;
}

/** The title at the top of the page. It is changed where it stands, and is not part of the text. */
export function PageTitle({ title, editable, kind, onRename, onTyping, onDone }: Props) {
  const [typed, setTyped] = useState<string | null>(null);
  const [error, setError] = useState(false);
  useLayoutEffect(() => {
    document.title = `${titled(title)}, CLC Book`;
  }, [title]);
  const save = () => {
    const words = tidy(typed ?? title);
    if (isTooLong(words)) {
      setError(true);
      return false;
    }
    setTyped(null);
    if (words !== "" && words !== title) onRename(words);
    return true;
  };
  const latest = useRef({ save, onTyping });
  useLayoutEffect(() => {
    latest.current = { save, onTyping };
  });
  const isTyping = typed !== null && typed !== title;
  useEffect(() => {
    latest.current.onTyping(isTyping);
  }, [isTyping]);
  useEffect(
    () => () => {
      latest.current.onTyping(false);
      latest.current.save(); // the page has gone, but not what was typed
    },
    [],
  );
  const shown = typed ?? title;
  return (
    <div className="page-title">
      {/* The copy behind it makes the field as high as its words need. */}
      <h1 tabIndex={-1} data-title="" className="grows" data-words={`${shown} `}>
        {editable ? (
          <textarea
            rows={1}
            dir="auto"
            aria-label={`Title of the ${kind}`}
            aria-invalid={error || undefined}
            enterKeyHint="done"
            placeholder="Untitled"
            value={shown}
            onChange={(event) => {
              setTyped(event.target.value);
              setError(false);
            }}
            onKeyDown={(event) => {
              // Not while a word is still being put together, as in Japanese.
              if (isInWord(event.nativeEvent)) return;
              if (event.key === "Enter") {
                event.preventDefault();
                if (save()) onDone();
              } else if (event.key === "Escape" && (typed !== null || error)) {
                event.stopPropagation(); // the next one leaves Focus
                setTyped(null);
                setError(false);
              }
            }}
            onBlur={save}
          />
        ) : (
          <span dir="auto">{titled(title)}</span>
        )}
      </h1>
      {error && (
        <p role="alert" className="field-error">
          {messages.bad_title}
        </p>
      )}
    </div>
  );
}
