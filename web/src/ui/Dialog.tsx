import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { Icon } from "./Icon";

interface Props {
  title: string;
  /** Escape was pressed. Whoever shows the dialog takes it away. */
  onClose: () => void;
  /** A sheet has a button to close it, and closes when the page behind it is pressed. */
  sheet?: boolean;
  /**
   * It comes by itself, and perhaps in the middle of a word. The focus goes to its title, so that
   * no key presses a button.
   */
  calm?: boolean;
  children: ReactNode;
}

/**
 * A question over the page, there for as long as it is rendered. The focus goes to the element
 * with data-focus, or else to the first one that can have it, and back where it was at the end.
 */
export function Dialog({ title, onClose, sheet = false, calm = false, children }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  // Before the dialog leaves the page, or the browser would not give the focus back.
  useLayoutEffect(() => {
    const element = dialog.current;
    if (element === null) return;
    element.showModal();
    element.querySelector<HTMLElement>("[data-focus]")?.focus();
    return () => {
      element.close();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className={sheet ? "side-sheet" : undefined}
      aria-labelledby={id}
      onClick={(event) => {
        if (!sheet || event.target !== event.currentTarget) return;
        const { top, right, bottom, left } = event.currentTarget.getBoundingClientRect();
        const { clientX: x, clientY: y } = event;
        if (x < left || x > right || y < top || y > bottom) onClose();
      }}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-head">
        <h2 id={id} tabIndex={calm ? -1 : undefined} data-focus={calm ? "" : undefined}>
          {title}
        </h2>
        {sheet && (
          <button type="button" className="tool" aria-label="Close" onClick={onClose}>
            <Icon name="close" />
          </button>
        )}
      </div>
      {children}
    </dialog>
  );
}
