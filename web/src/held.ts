/** Keys that say something else than they seem to. */

import { useEffect } from "react";

/**
 * Whether the key belongs to a word that is still being put together, as in Japanese. Safari ends
 * such a word before it tells of the Enter that did it, and only the number is left to know it by.
 */
export const isInWord = (event: KeyboardEvent): boolean =>
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- nothing else tells it
  event.isComposing || event.keyCode === 229;

let ends: (() => void) | null = null;
/**
 * Enter does nothing more until it was up once. Held a moment too long, it would go on in what
 * opens or has the focus next: choose there as well, or make new lines in the text.
 */
export function untilEnterIsUp(): void {
  if (ends !== null) return;
  const look = (event: KeyboardEvent) => {
    if (event.key !== "Enter") return;
    if (event.type === "keydown" && event.repeat) {
      event.preventDefault();
      event.stopImmediatePropagation();
    } else ends?.();
  };
  window.addEventListener("keydown", look, true);
  window.addEventListener("keyup", look, true);
  ends = () => {
    window.removeEventListener("keydown", look, true);
    window.removeEventListener("keyup", look, true);
    ends = null;
  };
}

/** Longer than this no system takes for a double click. */
const DOUBLE = 1_000;
/**
 * The other presses of a double click do nothing. The first one closed what it was made on, and
 * they would be made on whatever is behind that.
 */
export function onlyOneClick(): void {
  const kinds = ["mousedown", "mouseup", "click", "dblclick"];
  const end = () => {
    clearTimeout(timer);
    for (const kind of kinds) window.removeEventListener(kind, look, true);
  };
  const look = (event: Event) => {
    if ((event as MouseEvent).detail < 2) {
      end();
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const timer = setTimeout(end, DOUBLE);
  for (const kind of kinds) window.addEventListener(kind, look, true);
}

/** For a dialog that goes on with Enter from step to step. */
export function useSingleEnter(step: string): void {
  useEffect(() => {
    untilEnterIsUp();
    return untilEnterIsUp;
  }, [step]);
}
