import { useEffect, useLayoutEffect, useRef } from "react";
import { Button } from "../../ui/Button";
import { Icon } from "../../ui/Icon";
import { KEEPS_SELECTION, type Chosen } from "./useSelection";

interface Props {
  /** Read aloud when it comes, without the focus. "" if there is nothing to say. */
  says: string;
  /** What it says is about these selected words, which it must neither cover nor end. */
  selected: Chosen | "too long" | null;
  action?: { name: string; go: () => void } | undefined;
  onClose?: (() => void) | undefined;
}

/** Over the lower edge of the window. It is always there, or a screen reader would not tell of it. */
export function CommentBar({ says, selected, action, onClose }: Props) {
  const bar = useRef<HTMLDivElement>(null);
  const offers = selected !== null && action !== undefined;

  // Words at the lower edge move up from under it.
  useLayoutEffect(() => {
    if (selected === null || bar.current === null) return;
    const selection = document.getSelection();
    if (selection === null || selection.rangeCount === 0) return;
    const last = Array.from(selection.getRangeAt(0).getClientRects()).at(-1);
    const { top } = bar.current.getBoundingClientRect();
    if (last !== undefined && last.top < window.innerHeight && last.bottom > top)
      window.scrollBy(0, last.bottom - top + 12);
  }, [selected]);

  // There can be many footnotes between the words and the bar.
  useEffect(() => {
    if (!offers) return;
    const toBar = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || event.shiftKey || event.defaultPrevented) return;
      const { activeElement } = document;
      if (activeElement !== null && activeElement.matches("a, button, input, textarea")) return;
      event.preventDefault();
      bar.current?.querySelector("button")?.focus();
    };
    document.addEventListener("keydown", toBar);
    return () => {
      document.removeEventListener("keydown", toBar);
    };
  }, [offers]);

  return (
    <div
      ref={bar}
      className={says === "" ? "comment-bar" : "comment-bar comment-bar-shown"}
      {...{ [KEEPS_SELECTION]: "" }}
      onMouseDown={(event) => {
        event.preventDefault();
      }}
    >
      <p role="status" className={offers ? "sr-only" : undefined}>
        {says}
      </p>
      {action !== undefined && (
        <Button kind="main" onClick={action.go}>
          {action.name}
        </Button>
      )}
      {onClose !== undefined && (
        <button type="button" className="tool" aria-label="Close" onClick={onClose}>
          <Icon name="close" />
        </button>
      )}
    </div>
  );
}
