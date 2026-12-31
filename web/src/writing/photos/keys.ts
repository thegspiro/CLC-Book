/** What is typed while a photo is selected: it goes below the photo, and never in its place. */

import { closeHistory } from "@tiptap/pm/history";
import type { Node } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { isInWord } from "../../held";
import { belowPhoto, deletePhoto, selectedPhoto } from "./commands";
import { onlyPictures, tellOfPictures } from "./outside";

const below = (view: EditorView, words = "") =>
  view.editable && belowPhoto(words)(view.state, view.dispatch, view);

/**
 * An unseen place for a cursor right behind the photo that is selected. A voice, a pen, and some
 * keyboards write with no key before it, and where no line follows the photo the browser has
 * nowhere to begin the word, and drops it without telling anyone.
 */
function placeBehind(): HTMLElement {
  const place = document.createElement("div");
  place.className = "text-photo-behind";
  place.setAttribute("aria-hidden", "true");
  return place;
}

/**
 * Safari decides whether anything can be written at a selection as that is made. For a press that
 * is before the place behind the photo is there, and it forgets it with the focus. The editor
 * leaves alone what looks right to it.
 */
function selectAgain(view: EditorView): void {
  if (view.isDestroyed || !view.editable || !view.hasFocus()) return;
  const from = selectedPhoto(view.state)?.from;
  const photo = from === undefined ? null : view.nodeDOM(from);
  if (photo?.parentNode !== view.dom) return;
  const at = [...view.dom.childNodes].indexOf(photo as ChildNode);
  document.getSelection()?.setBaseAndExtent(view.dom, at, view.dom, at + 1);
}

export function photoKeys(): Plugin {
  /** The text with an empty line below a photo, made for a key that did not say which it is. */
  let made: { doc: Node; photo: number } | null = null;
  /** It was the key that takes the photo out, as is known only when the browser asks for that. */
  const takeBack = (view: EditorView): boolean => {
    const { state } = view;
    if (made?.doc !== state.doc || state.selection.head !== made.photo + 2) return false;
    view.dispatch(closeHistory(state.tr.delete(made.photo, made.photo + 3)).scrollIntoView());
    return true;
  };
  return new Plugin({
    view: () => ({
      update: (view, before) => {
        if (selectedPhoto(view.state) === null || view.state.selection.eq(before.selection)) return;
        // Once the browser is done with the press.
        setTimeout(selectAgain, 0, view);
      },
    }),
    props: {
      decorations: (state) => {
        const photo = selectedPhoto(state);
        if (photo === null) return null;
        // `raw`, or the editor would make it one that cannot be written in.
        const behind = Decoration.widget(photo.to, placeBehind, { raw: true, key: "behind" });
        return DecorationSet.create(state.doc, [behind]);
      },
      handleKeyDown: (view, event) => {
        made = null;
        // The cursor has to be in its line before the first letter comes, or it is there twice.
        if (!isInWord(event) && !["Unidentified", "Process", "Dead"].includes(event.key))
          return false;
        const photo = selectedPhoto(view.state)?.from;
        if (photo === undefined || !below(view)) return false;
        made = { doc: view.state.doc, photo };
        return false;
      },
      handleTextInput: (view, _from, _to, words) => below(view, words),
      handleDOMEvents: {
        focus: (view) => {
          setTimeout(selectAgain, 0, view);
          return false;
        },
        compositionstart: (view) => {
          below(view);
          return false;
        },
        paste: (view, { clipboardData }) => {
          if (view.editable && onlyPictures(clipboardData)) tellOfPictures(view.dom);
          return false;
        },
        // Where no key is named, as from most keyboards on a screen, a list of emoji, or a voice.
        beforeinput: (view, event) => {
          const { inputType, data, cancelable } = event;
          if (!view.editable || view.composing) return false;
          if (!cancelable) {
            if (inputType.startsWith("insert")) below(view);
            return false;
          }
          const way = /^delete.*(Backward|Forward)$/.exec(inputType)?.[1];
          let isDone = false;
          if (way !== undefined) {
            const by = way === "Backward" ? -1 : 1;
            isDone = takeBack(view) || deletePhoto(by)(view.state, view.dispatch, view);
          } else if (selectedPhoto(view.state) !== null) {
            if (/^insert(Paragraph|LineBreak)$/.test(inputType)) isDone = below(view);
            else if (inputType.startsWith("insert") && inputType !== "insertFromDrop" && data)
              isDone = /[\r\n]/.test(data) ? view.pasteText(data) : below(view, data);
          }
          if (isDone) event.preventDefault();
          return isDone;
        },
      },
    },
  });
}
