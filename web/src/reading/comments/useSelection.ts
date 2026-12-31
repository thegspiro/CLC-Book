import { useEffect, useState, type RefObject } from "react";
import { wordsIn, type About } from "./places";

/** Words that the reader has selected, and the paragraph or heading in which they begin. */
export interface Chosen {
  about: About;
  line: HTMLElement | null;
}

/** While a selection is made, it changes many times a second. */
const SETTLE_MS = 200;

/** What a press on this must not take away. A phone ends the selection before it tells of the press. */
export const KEEPS_SELECTION = "data-keeps-selection";

/**
 * The words that are selected in the text in `root`, as soon as the selection rests: with the
 * mouse when its button is up, on a phone also while the menu of the phone is over them.
 */
export function useSelection(
  root: RefObject<HTMLElement | null>,
  text: string,
): { chosen: Chosen | "too long" | null; endSelection: () => void } {
  const [chosen, setChosen] = useState<Chosen | "too long" | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let isHeld = false;
    const look = () => {
      if (isHeld) return;
      const found = selectedIn(root.current, text);
      setChosen((last) => (isSame(last, found) ? last : found));
    };
    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(look, SETTLE_MS);
    };
    const press = ({ pointerType, target }: PointerEvent) => {
      isHeld =
        pointerType === "mouse" ||
        (target instanceof Element && target.closest(`[${KEEPS_SELECTION}]`) !== null);
    };
    const release = () => {
      isHeld = false;
      later();
    };
    later();
    document.addEventListener("selectionchange", later);
    window.addEventListener("pointerdown", press, true);
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", release, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("selectionchange", later);
      window.removeEventListener("pointerdown", press, true);
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", release, true);
    };
  }, [root, text]);
  return {
    chosen,
    endSelection: () => {
      document.getSelection()?.removeAllRanges();
      setChosen(null);
    },
  };
}

function selectedIn(root: HTMLElement | null, text: string): Chosen | "too long" | null {
  const selection = document.getSelection();
  if (root === null || selection === null || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const about = wordsIn(root, range, text);
  if (about === null || about === "too long") return about;
  const { startContainer: node } = range;
  const element = node instanceof Element ? node : node.parentElement;
  const line = element?.closest<HTMLElement>("p, h2, h3") ?? null;
  return { about, line: root.contains(line) ? line : null };
}

function isSame(one: Chosen | "too long" | null, other: Chosen | "too long" | null): boolean {
  if (one === null || other === null || one === "too long" || other === "too long")
    return one === other;
  const { words, place } = one.about;
  return words === other.about.words && place === other.about.place && one.line === other.line;
}
