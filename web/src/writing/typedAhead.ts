/**
 * What is typed while a chapter opens. Whoever goes to a chapter and writes on at once has no
 * field yet for the letters, so they are held here, and the text takes them when it is there.
 *
 * Letters only ever go to the place they were typed for. They leave this file when that text takes
 * them, or when their person closes the notice that shows them. No React here.
 *
 *  what there is  what it is                                 who gets the keys of the window
 *  -------------  -----------------------------------------  ----------------------------------------
 *  nothing        another page, or nobody is signed in       nobody
 *  own            the chapter on the screen, if any: still   own, while it listens: until its text
 *                 opening, open, or not to be written in     takes them, or a field has the focus
 *  away           the way to another chapter or page, which  away, and own gets none. A page, unlike
 *                 may wait for a save, together with own     a chapter, holds nothing
 *  calledOff      letters with no way any more, by person    no keys: a notice shows them on every
 *                 and chapter                                screen, and they go in nowhere by themselves
 *
 *  event                                 what happens
 *  ------------------------------------  --------------------------------------------------------
 *  a link or Back to another chapter     an older away is called off, a new one begins. "/" and
 *                                        "/write" are the last chapter as it is at that moment
 *  the same link again                   away goes on with its letters
 *  Back to another chapter               also takes the focus from the text that is about to go
 *  a link or Back to another page        an older away is called off, and nothing is held
 *  a link to the chapter on the screen,  away is called off, and own goes on as it was
 *  a key or a press in its text, "Stay
 *  here": cancel()
 *  shown(): a chapter is on the screen   own begins with the letters of away, if it was the way to
 *                                        this one. An away to elsewhere and an own of another
 *                                        chapter are called off
 *  another screen has come instead       away is called off
 *  take(): the text is there             it gets the letters of own, never those of away
 *  receive(): it is there, and has not   the next letter goes straight to it
 *  the focus
 *  settle(): it is not to be written in  own shows its letters, and only goes on with a sentence
 *                                        that has begun
 *  resume(): it is asked for again, or   own listens again, and keeps its letters
 *  the cursor is about to jump in it
 *  left(): the chapter has gone          the letters own still has are called off
 *  of(): someone else, or nobody, is     all is called off for the person it was, and shown to
 *  signed in                             nobody else
 *  close()                               the person has put it in the text, or is done with it
 *
 * An accent that is typed before its letter: the browser tells of the finished letter only with
 * the keypress, so the key itself is let through. If no keypress comes, the plain letter counts.
 * Writing that needs a window of its own to choose the letters, and the keyboard on a screen, give
 * a page nothing while no field has the focus, so there is nothing to hold.
 */
import { useSyncExternalStore } from "react";
import { lastPath } from "./lastPlace";

interface Held {
  /** The chapter that it is for. */
  path: string;
  words: string;
  isListening: boolean;
  /** Whether someone has gone along the page by hand since, with the Tab key or a press. */
  hasWandered: boolean;
}
interface Own extends Held {
  /** Whether it is known that there is no text to write in. */
  isSettled: boolean;
  /** The text itself, when it is there without the focus. */
  put: ((words: string) => void) | null;
}
/** Letters whose way was called off. */
export interface CalledOff {
  id: number;
  user: string;
  path: string;
  words: string;
}

let user: string | null = null;
let own: Own | null = null;
let away: Held | null = null;
let count = 0;
let calledOff: readonly CalledOff[] = [];
/** After the key of an accent: the letter that was pressed next, if any. */
let accent: { letter: string | null } | null = null;
const watchers = new Set<() => void>();

const tellAll = () => {
  for (const tell of watchers) tell();
};
const fresh = (path: string, words: string): Held => ({
  ...{ path, words, isListening: true, hasWandered: false },
});

/** Another place for these letters, where they are shown. */
function callOff(held: Held | null): void {
  if (held === null || held.words === "" || user === null) return;
  calledOff = [...calledOff, { id: ++count, user, path: held.path, words: held.words }];
}
function cancel(): void {
  if (away === null) return;
  callOff(away);
  away = null;
  accent = null;
  tellAll();
}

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
  // Text, which may be one letter of several parts. The others have names, such as "Tab".
  if (/^[ -~]{2,}$/.test(key)) return null;
  if (event.getModifierState("AltGraph")) return key;
  // On a Mac the Alt key makes letters too, such as “ and é.
  return ctrlKey || (altKey && key <= "~") ? null : key;
}

/** Holds it, or gives it to the text that is there. */
function hold(letter: string): void {
  accent = null;
  const held = away ?? own;
  if (held === null) return;
  if (held === own && own.put !== null) {
    own.put(letter);
    return;
  }
  held.words += letter;
  tellAll();
}
/** The browser made nothing of the accent and this letter. */
function endAccent(): void {
  const letter = accent?.letter ?? null;
  if (letter !== null) hold(letter);
}

function onKey(event: KeyboardEvent): void {
  endAccent();
  const held = away ?? own;
  if (held?.isListening !== true || isField(event.target)) return;
  if (event.key === "Tab") onPress();
  const isAccent = event.key === "Dead";
  const letter = isAccent ? null : letterOf(event);
  if (letter === null && !isAccent) return;
  const isPress = letter === " " || letter === "\n";
  const put = held === own ? own.put : null;
  if (held.hasWandered && (put !== null || (isPress && isIn(event.target, "a, button, summary"))))
    return;
  if (isAccent) {
    accent = { letter: null };
    return;
  }
  // They scroll a page that is there already.
  if (letter === null || (put !== null && isPress && accent === null)) return;
  event.stopPropagation();
  if (accent !== null && letter !== "\n") {
    accent.letter = letter;
    return;
  }
  // Or a space scrolls, and Enter presses the link once more.
  event.preventDefault();
  // The key that pressed the link may still be down.
  if (letter === "\n" && event.repeat) return;
  hold(letter);
}
function onKeyPress(event: KeyboardEvent): void {
  if ((accent?.letter ?? null) === null || isField(event.target) || event.key === "Enter") return;
  event.preventDefault();
  event.stopPropagation();
  hold(event.key);
}

function onClick(event: MouseEvent): void {
  const link = event.target instanceof Element ? event.target.closest("a") : null;
  if (link === null || link.target !== "" || link.origin !== location.origin) return;
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
    return;
  goingTo(link.pathname);
}
/** The page that a link leads to. */
export const addressOf = (path: string, by: string) =>
  path === "/" || path === "/write" ? lastPath(by) : path;
function goingTo(path: string): void {
  if (user === null) return;
  // The last chapter may be another one by the time that someone gets there.
  const to = addressOf(path, user);
  if (to === own?.path) {
    cancel();
    return;
  }
  const words = away?.path === to ? away.words : "";
  if (away?.path !== to) cancel();
  if (/^\/write\/\d+$/.test(to)) away = fresh(to, words);
  else away = { ...fresh(to, ""), isListening: false };
  accent = null;
  tellAll();
}

function onFocus({ target }: FocusEvent): void {
  if (isField(target) || isIn(target, "dialog, [role='dialog']")) {
    if (own !== null) own.isListening = false;
    if (away !== null) away.isListening = false;
  }
  // Another screen has come instead, which has the focus on its heading.
  else if (own === null && isIn(target, "h1")) cancel();
}

function onPress(): void {
  if (away !== null) away.hasWandered = true;
  if (own === null) return;
  own.hasWandered = true;
  if (own.isSettled) own.isListening = false;
}

window.addEventListener("keydown", onKey, { capture: true });
window.addEventListener("keypress", onKeyPress, { capture: true });
window.addEventListener("keyup", endAccent, { capture: true });
window.addEventListener("click", onClick, { capture: true });
window.addEventListener("focusin", onFocus, { capture: true });
window.addEventListener("pointerdown", onPress, { capture: true });
window.addEventListener("popstate", () => {
  goingTo(location.pathname);
  // The address has changed, and the page follows in a moment. Until then its text, which still
  // has the focus, would get the letters for the next one.
  const active = document.activeElement;
  if (
    own !== null &&
    away?.isListening === true &&
    active instanceof HTMLElement &&
    isField(active)
  )
    active.blur();
});

/** The chapter on the screen begins to listen, anew or once more. */
const begin = (path: string, words: string) => {
  own = { ...fresh(path, words), isSettled: false, put: null };
  tellAll();
};

/** Who is signed in. Nothing is held for nobody. */
function of(now: string | null): void {
  if (now === user) return;
  callOff(own);
  callOff(away);
  own = null;
  away = null;
  accent = null;
  user = now;
  tellAll();
}

export const typedAhead = {
  of,
  /** What is held for the chapter on the screen. */
  words: () => own?.words ?? "",
  calledOff: () => calledOff,
  /** Whether any letters, of anyone, are here and nowhere else. */
  isHolding: () => calledOff.length > 0 || [own, away].some((held) => (held?.words ?? "") !== ""),
  /** Whether someone is on the way to another place, so that nothing here may take their keys. */
  isAway: () => away !== null,
  watch: (tell: () => void) => {
    watchers.add(tell);
    return () => {
      watchers.delete(tell);
    };
  },
  /** The screen of this chapter is there. Its text may come later. */
  shown: (path: string, by: string) => {
    of(by);
    if (own?.path !== path) {
      callOff(own);
      own = null;
    }
    const typed = away?.path === path ? away.words : "";
    if (away?.path !== path) callOff(away);
    away = null;
    begin(path, (own?.words ?? "") + typed);
    if (own !== null) own.isListening = !isField(document.activeElement);
  },
  /** That screen has gone. */
  left: (path: string) => {
    if (own?.path !== path) return;
    callOff(own);
    own = null;
    accent = null;
    tellAll();
  },
  cancel,
  /** All of it, for the text, which gets the keys itself from now on. */
  take: () => {
    if (own === null) return "";
    const { words } = own;
    own.words = "";
    own.isListening = false;
    if (away === null) accent = null;
    tellAll();
    return words;
  },
  /** For a text that is there without the focus: the next letter goes to it. */
  receive: (put: (words: string) => void) => {
    if (own === null) return;
    begin(own.path, own.words);
    own.put = put;
  },
  /** There is no text to write in. Only a sentence that has begun is still listened to. */
  settle: () => {
    if (own === null) return;
    own.isSettled = true;
    own.isListening &&= own.words !== "";
  },
  /** The text is asked for once more. */
  resume: () => {
    if (own !== null) begin(own.path, own.words);
  },
  close: (done: CalledOff) => {
    calledOff = calledOff.filter((one) => one !== done);
    tellAll();
  },
};

export const useTypedAhead = () => useSyncExternalStore(typedAhead.watch, typedAhead.words);
export const useCalledOff = () => useSyncExternalStore(typedAhead.watch, typedAhead.calledOff);
