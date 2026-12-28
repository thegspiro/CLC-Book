/**
 * What is typed while a chapter opens. Whoever goes to a chapter and writes on at once has no
 * field yet for the letters, so they are held here, and the text takes them when it is there.
 */
import { useSyncExternalStore } from "react";

interface Move {
  /** The chapter that it is for, or "/write" for the last one. */
  path: string;
  words: string;
  isListening: boolean;
  /** Whether someone has gone along the page by hand since, with the Tab key or a press. */
  hasWandered: boolean;
  /** Whether it is known that there is no text to write in. */
  isSettled: boolean;
  /** The text itself, when it is there without the focus. */
  put: ((words: string) => void) | null;
}

let move: Move | null = null;
/** The chapter that is on the screen. */
let here: string | null = null;
const watchers = new Set<() => void>();

const set = (next: Move | null) => {
  const before = move?.words ?? "";
  move = next;
  if ((next?.words ?? "") !== before) for (const tell of watchers) tell();
};
const change = (more: Partial<Move>) => {
  if (move !== null) set({ ...move, ...more });
};
const begin = (path: string) => {
  const words = move?.path === path ? move.words : "";
  set({ path, words, isListening: true, hasWandered: false, isSettled: false, put: null });
};

/** Whether it is in one of these. */
export const isIn = (target: EventTarget | null, which: string) =>
  target instanceof Element && target.closest(which) !== null;
/** Whether this takes letters itself. */
export const isField = (target: EventTarget | null) =>
  isIn(target, "input, textarea, select, [contenteditable='true']");

/** The letter this key makes, or null. */
function letterOf(event: KeyboardEvent): string | null {
  const { key, ctrlKey, altKey, metaKey, shiftKey } = event;
  if (event.isComposing || metaKey) return null;
  if (key === "Enter") return ctrlKey || altKey || shiftKey ? null : "\n";
  // One letter, which may have two halves. The others have names, such as "Tab".
  if (!/^.$/u.test(key)) return null;
  if (event.getModifierState("AltGraph")) return key;
  // On a Mac the Alt key makes letters too, such as “ and é.
  return ctrlKey || (altKey && key <= "~") ? null : key;
}

function onKey(event: KeyboardEvent): void {
  if (move?.isListening !== true || isField(event.target)) return;
  if (event.key === "Tab") onPress();
  const letter = letterOf(event);
  if (letter === null) return;
  const isPress = letter === " " || letter === "\n";
  const { hasWandered, put, words } = move;
  if (hasWandered && (put !== null || (isPress && isIn(event.target, "a, button, summary"))))
    return;
  // They scroll a page that is there already.
  if (put !== null && isPress) return;
  // Or a space scrolls, and Enter presses the link once more.
  event.preventDefault();
  event.stopPropagation();
  // The key that pressed the link may still be down.
  if (letter === "\n" && event.repeat) return;
  if (put === null) change({ words: words + letter });
  else put(letter);
}

function onClick(event: MouseEvent): void {
  const link = event.target instanceof Element ? event.target.closest("a") : null;
  if (link === null || link.target !== "" || link.origin !== location.origin) return;
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
    return;
  goingTo(link.pathname);
}
function goingTo(path: string): void {
  if (path === here) return;
  if (path === "/" || /^\/write(\/\d+)?$/.test(path)) begin(path === "/" ? "/write" : path);
  else set(null);
}

function onFocus({ target }: FocusEvent): void {
  if (isField(target) || isIn(target, "dialog, [role='dialog']")) change({ isListening: false });
  // Another screen has come instead, which has the focus on its heading.
  else if (here === null && isIn(target, "h1")) change({ isListening: false });
}

function onPress(): void {
  if (move?.isSettled === true) change({ isListening: false });
  else change({ hasWandered: true });
}

window.addEventListener("keydown", onKey, { capture: true });
window.addEventListener("click", onClick, { capture: true });
window.addEventListener("focusin", onFocus, { capture: true });
window.addEventListener("pointerdown", onPress, { capture: true });
window.addEventListener("popstate", () => {
  goingTo(location.pathname);
});

export const typedAhead = {
  words: () => move?.words ?? "",
  watch: (tell: () => void) => {
    watchers.add(tell);
    return () => {
      watchers.delete(tell);
    };
  },
  /** The screen of this chapter is there. Its text may come later. */
  shown: (path: string) => {
    here = path;
    if (move?.path === "/write") change({ path });
    if (move?.path !== path) begin(path);
    change({ isListening: !isField(document.activeElement) });
  },
  /** That screen has gone. */
  left: (path: string) => {
    if (here !== path) return;
    here = null;
    if (move?.path === path) set(null);
  },
  /** Nobody goes to another chapter after all. */
  cancel: () => {
    if (move?.path !== here) set(null);
  },
  /** All of it, for the text, which gets the keys itself from now on. */
  take: () => {
    const words = move?.words ?? "";
    change({ words: "", isListening: false });
    return words;
  },
  /** For a text that is there without the focus: the next letter goes to it. */
  receive: (put: (words: string) => void) => {
    if (here === null) return;
    begin(here);
    change({ put });
  },
  /** There is no text to write in. Only a sentence that has begun is still listened to. */
  settle: () => {
    change({ isSettled: true, isListening: move?.isListening === true && move.words !== "" });
  },
  /** The text is asked for once more. */
  resume: () => {
    if (here !== null) begin(here);
  },
};

export const useTypedAhead = () => useSyncExternalStore(typedAhead.watch, typedAhead.words);
