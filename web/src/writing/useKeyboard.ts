import { useEffect } from "react";

/**
 * How much of the window the keys on the screen cover, in --keyboard, for what stands at its
 * bottom. Only Safari needs it: elsewhere the window itself gets lower (see index.html).
 */
export function useKeyboard(): void {
  useEffect(() => {
    const view = window.visualViewport;
    if (!view) return;
    const { style } = document.documentElement;
    const measure = () => {
      const covered = window.innerHeight - view.height - view.offsetTop;
      // Less than that is a bar of the browser, or the page made larger with two fingers.
      const keys = view.scale === 1 && covered > 80 ? Math.round(covered) : 0;
      style.setProperty("--keyboard", `${keys}px`);
    };
    view.addEventListener("resize", measure);
    view.addEventListener("scroll", measure);
    return () => {
      view.removeEventListener("resize", measure);
      view.removeEventListener("scroll", measure);
      style.removeProperty("--keyboard");
    };
  }, []);
}
