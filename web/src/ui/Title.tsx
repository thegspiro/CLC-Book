import { useLayoutEffect, useRef } from "react";

/**
 * The heading of a screen. It names the window, and takes the focus when the screen opens or
 * turns into another one. React may keep this element for the next screen, so the words decide.
 * With `of`, it is the screen of that one thing, which can get another name while it is open.
 */
export function Title({ children, of }: { children: string; of?: number }) {
  const heading = useRef<HTMLHeadingElement>(null);
  // Before the screen is painted, so that the heading is never there without the focus.
  useLayoutEffect(() => {
    document.title = `${children}, CLC Book`;
  }, [children]);
  useLayoutEffect(() => {
    document.documentElement.scrollTop = 0;
    heading.current?.focus({ preventScroll: true });
  }, [of ?? children]);
  return (
    <h1 ref={heading} tabIndex={-1}>
      {children}
    </h1>
  );
}
