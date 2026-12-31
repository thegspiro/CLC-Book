/** Writing, Editing, and Focus: which one is on, and the keys for them and for the marks. */

import { isInWord } from "../held";
import type { Editor } from "@tiptap/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { isApple } from "../keyNames";
import { recall, remember } from "../stored";
import type { PrivateKind } from "./kinds";
import { toggleMark } from "./marking";

export type View = "writing" | "editing" | "focus";

/**
 * Digits that go on from those of the headings. With them, neither browsers nor screen readers do
 * anything of their own. 8 is left out: on a Mac it makes the screen larger.
 */
export const views: { view: View; name: string; keys: string }[] = [
  { view: "writing", name: "Writing", keys: "Ctrl+Alt+7" },
  { view: "editing", name: "Editing", keys: "Ctrl+Alt+9" },
  { view: "focus", name: "Focus", keys: "Ctrl+Alt+0" },
];

/** As in Word for a footnote. */
export const CITE_KEYS = "Ctrl+Alt+F";

export const TAG_KEYS = "Ctrl+Alt+T";

export const PHOTO_KEYS = "Ctrl+Alt+P";

const NAME = "write.view";

/** What the person is looking at: a place on the page, and how far down the window it is. */
interface Anchor {
  top: () => number;
  was: number;
}

function anchorIn(editor: Editor | null): Anchor | null {
  if (editor === null || editor.isDestroyed) return null;
  const { view } = editor;
  const cursor = () => view.coordsAtPos(view.state.selection.head).top;
  const was = cursor();
  if (was > 0 && was < window.innerHeight) return { top: cursor, was };
  const block = [...view.dom.children].find((one) => one.getBoundingClientRect().bottom > 130);
  if (block === undefined) return null;
  const top = () => block.getBoundingClientRect().top;
  return { top, was: top() };
}

/**
 * Writing or Editing, as this person chose on this device, and Focus on top of either for as long
 * as this page is open. The place on the page stays where it is in the window.
 */
export function useView(userKey: string, editor: Editor | null) {
  const [chosen, setChosen] = useState<"writing" | "editing">(() =>
    recall(NAME, userKey) === "editing" ? "editing" : "writing",
  );
  const [isFocus, setFocus] = useState(false);
  const anchor = useRef<Anchor | null>(null);
  const view: View = isFocus ? "focus" : chosen;
  const setView = (next: View) => {
    if (next === view) return;
    anchor.current = anchorIn(editor);
    setFocus(next === "focus");
    if (next === "focus") return;
    setChosen(next);
    remember(NAME, userKey, next);
  };
  useLayoutEffect(() => {
    const kept = anchor.current;
    anchor.current = null;
    if (kept !== null) window.scrollTo(0, window.scrollY + kept.top() - kept.was);
  }, [view]);
  return {
    view,
    setView,
    leaveFocus: () => {
      setView(chosen);
    },
  };
}

interface Actions {
  editor: Editor | null;
  editable: boolean;
  view: View;
  setView: (view: View) => void;
  leaveFocus: () => void;
  stop: () => void;
  cite: () => void;
  tag: () => void;
  photo: () => void;
}

const marks: Record<string, PrivateKind> = { 3: "like", 4: "reEdit", 5: "comeBack" };

/** The keys for the views, anywhere on the page, and for the marks, Cite, Tag, and Photo, in the text. */
export function useMarkKeys(actions: Actions): void {
  const latest = useRef(actions);
  useLayoutEffect(() => {
    latest.current = actions;
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const { editor, editable, view, setView, leaveFocus, stop, cite, tag, photo } =
        latest.current;
      if (isInWord(event) || document.querySelector("dialog[open]") !== null) return;
      if (event.key === "Escape" && view === "focus") {
        leaveFocus();
        return;
      }
      const isMod = isApple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!isMod || !event.altKey || event.shiftKey) return;
      // On a Mac Option makes another letter of it. Elsewhere such a letter is one to be typed.
      const sign = isApple ? event.code.replace(/^(Digit|Key)/, "") : event.key.toUpperCase();
      const isCite = sign === "F";
      const isTag = sign === "T";
      const isPhoto = sign === "P";
      const to = views.find(({ keys }) => keys.endsWith(`+${sign}`))?.view;
      const kind = marks[sign];
      if (to !== undefined) {
        if (to === "focus" && view === "focus") leaveFocus();
        else setView(to);
      } else if (sign !== "6" && !isCite && !isTag && !isPhoto && kind === undefined) return;
      else if (editor !== null && editable && editor.view.hasFocus()) {
        // In Focus a tag could not be seen, and the two other marks only in Editing.
        if (isCite) cite();
        else if (isPhoto) photo();
        else if (isTag) {
          if (view !== "focus") tag();
        } else if (sign === "6") stop();
        else if (kind !== undefined && (kind === "comeBack" || view === "editing"))
          toggleMark(editor, kind);
      }
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, []);
}
