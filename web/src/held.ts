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

/** For a dialog that goes on with Enter from step to step. */
export function useSingleEnter(step: string): void {
  useEffect(() => {
    untilEnterIsUp();
    return untilEnterIsUp;
  }, [step]);
}
