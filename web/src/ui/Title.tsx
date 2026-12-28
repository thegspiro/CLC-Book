import { useLayoutEffect, useRef } from "react";

/**
 * The heading of a screen. It names the window, and takes the focus when the screen opens or
 * turns into another one. React may keep this element for the next screen, so the words decide.
 */
export function Title({ children }: { children: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  // Before the screen is painted, so that the heading is never there without the focus.
  useLayoutEffect(() => {
    document.title = `${children}, CLC Book`;
    document.documentElement.scrollTop = 0;
    heading.current?.focus({ preventScroll: true });
  }, [children]);
  return (
    <h1 ref={heading} tabIndex={-1}>
      {children}
    </h1>
  );
}
