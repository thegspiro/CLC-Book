import { useLayoutEffect, useRef } from "react";

interface Props {
  children: string;
  /** It comes after an answer that took its time, so it leaves the focus with whoever moved on. */
  late?: boolean;
  /** What it is about. While that stays, other words for it, such as another day, take no focus. */
  about?: string;
  /** What the window is called, where that is not these words and the name of the app. */
  names?: string;
}

/**
 * The heading of a screen. It names the window, and takes the focus when the screen opens or
 * turns into another one. React may keep this element for the next screen, so the words decide.
 */
export function Title({ children, late = false, about, names }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  // Before the screen is painted, so that the heading is never there without the focus.
  const isLate = useRef(late);
  const last = useRef<string>(undefined);
  useLayoutEffect(() => {
    document.title = names ?? `${children}, CLC Book`;
  }, [children, names]);
  useLayoutEffect(() => {
    const isStill = about !== undefined && about === last.current;
    last.current = about;
    if (isStill) return;
    const { activeElement } = document;
    const wasLate = isLate.current;
    isLate.current = false; // another heading comes because something was pressed
    if (wasLate && activeElement !== null && activeElement !== document.body) return;
    document.documentElement.scrollTop = 0;
    heading.current?.focus({ preventScroll: true });
  }, [children, about]);
  return (
    <h1 ref={heading} tabIndex={-1}>
      {children}
    </h1>
  );
}
