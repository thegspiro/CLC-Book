import { useLayoutEffect, useRef } from "react";

interface Props {
  children: string;
  /** It comes after an answer that took its time, so it leaves the focus with whoever moved on. */
  late?: boolean;
}

/**
 * The heading of a screen. It names the window, and takes the focus when the screen opens or
 * turns into another one. React may keep this element for the next screen, so the words decide.
 */
export function Title({ children, late = false }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  // Before the screen is painted, so that the heading is never there without the focus.
  const isLate = useRef(late);
  useLayoutEffect(() => {
    document.title = `${children}, CLC Book`;
    const { activeElement } = document;
    const wasLate = isLate.current;
    isLate.current = false; // another heading comes because something was pressed
    if (wasLate && activeElement !== null && activeElement !== document.body) return;
    document.documentElement.scrollTop = 0;
    heading.current?.focus({ preventScroll: true });
  }, [children]);
  return (
    <h1 ref={heading} tabIndex={-1}>
      {children}
    </h1>
  );
}
