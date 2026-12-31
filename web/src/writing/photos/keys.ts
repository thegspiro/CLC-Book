/** What is typed while a photo is selected: it goes below the photo, and never in its place. */

import { closeHistory } from "@tiptap/pm/history";
import type { Node } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { belowPhoto, deletePhoto, selectedPhoto } from "./commands";
import { onlyPictures, tellOfPictures } from "./outside";

const below = (view: EditorView, words = "") =>
  view.editable && belowPhoto(words)(view.state, view.dispatch, view);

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
    props: {
      handleKeyDown: (view, { key }) => {
        made = null;
        // The cursor has to be in its line before the first letter comes, or it is there twice.
        if (!["Unidentified", "Process", "Dead"].includes(key)) return false;
        const photo = selectedPhoto(view.state)?.from;
        if (photo === undefined || !below(view)) return false;
        made = { doc: view.state.doc, photo };
        return false;
      },
      handleTextInput: (view, _from, _to, words) => below(view, words),
      handleDOMEvents: {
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
