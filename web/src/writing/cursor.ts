/**
 * The cursor when the text takes the focus. Left to itself the browser puts it at the start, and
 * nowhere at all if the first thing there is the label of a mark, which cannot be written in. So
 * the editor puts it where it was, or else at the first line.
 */

import { Extension, type Editor } from "@tiptap/core";
import { GapCursor } from "@tiptap/pm/gapcursor";
import { NodeSelection, Plugin, Selection, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { PHOTO } from "./photos/shape";

/** Whether letters have a place to go. What is selected in a label is left alone. */
function hasPlace(view: EditorView): boolean {
  const selection = document.getSelection();
  if (selection === null) return false;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  if (focusNode === null || !view.dom.contains(focusNode)) return false;
  if (anchorNode !== focusNode || anchorOffset !== focusOffset) return true;
  const around = focusNode instanceof Element ? focusNode : focusNode.parentElement;
  return around?.closest("[contenteditable]") === view.dom;
}

/**
 * Scrolls so that the cursor is not under what covers the edges of the window. The editor does it
 * for a change with `scrollIntoView()` too, but not while something else has the focus: once the
 * browser has told it of that, it takes nothing for the selection.
 */
export function showCursor(view: EditorView): void {
  const room = view.someProp("scrollMargin");
  const { top, bottom } = typeof room === "object" ? room : { top: 0, bottom: 0 };
  const at = view.coordsAtPos(view.state.selection.head);
  const under = at.bottom - (window.innerHeight - bottom);
  if (at.top < top) window.scrollBy(0, at.top - top);
  else if (under > 0) window.scrollBy(0, under);
}

/** The cursor at a mark or a note, in the middle of the window. */
export function toMark(editor: Editor, at: number) {
  const { doc, tr } = editor.state;
  editor.view.dispatch(tr.setSelection(TextSelection.near(doc.resolve(at))));
  elementAt(editor)?.scrollIntoView({ block: "center" });
}

/** Selects the photo at this place, in the middle of the window. */
export function toPhoto({ view, state }: Editor, at: number) {
  view.dispatch(state.tr.setSelection(NodeSelection.create(state.doc, at)));
  const photo = view.nodeDOM(at);
  if (photo instanceof Element) photo.scrollIntoView({ block: "center" });
}

/** What the cursor is at: the sign before it, as of a footnote, or else its paragraph. */
export function elementAt({ view, state }: Editor): Element | null {
  const { head } = state.selection;
  const sign = head > 0 ? view.nodeDOM(head - 1) : null;
  if (sign instanceof Element) return sign;
  const { node } = view.domAtPos(head);
  return node instanceof Element ? node : node.parentElement;
}

/**
 * Where letters can go next to what is selected: the nearest line, or behind all that is there if
 * it is nothing but photos and scene breaks.
 */
export function lineBeside({ $from, $to }: Selection): Selection {
  const doc = $to.doc;
  return (
    Selection.findFrom($to, 1, true) ??
    Selection.findFrom($from, -1, true) ??
    new GapCursor(doc.resolve(doc.content.size))
  );
}

/**
 * A scene break is selected, and a letter would take its place. Below a photo it goes by itself, so
 * one that somebody has selected stays so.
 */
function toLine(view: EditorView, isPlaced: boolean): void {
  const { selection, tr } = view.state;
  if (!(selection instanceof NodeSelection) || selection.node.isInline) return;
  if (isPlaced && selection.node.type.name === PHOTO) return;
  view.dispatch(tr.setSelection(lineBeside(selection)));
}

/**
 * For a moment after the focus came, the editor takes a cursor at the start of the text for one
 * that the browser put there, and puts it back. Once a key is pressed, the person went there. The
 * editor has no other way to be told.
 */
function goesByKey(view: EditorView): void {
  const { input } = view as unknown as { input: { lastFocus: number } };
  input.lastFocus = 0;
}

function cursorOnFocus(): Plugin {
  // The focus moves in the same task as the press of the mouse or key that moves it.
  let isPressed = false;
  let isTab = false;
  /** Whether only the window lost the focus. Its selection is as it was. */
  let isAway = false;
  /** Whether the cursor was put anywhere yet, or is only where a new text has it. */
  let isPlaced = false;
  let page: EditorView | null = null;
  const put = () => {
    if (page?.editable === true && page.hasFocus() && !hasPlace(page)) page.focus();
  };
  const onMouseDown = () => {
    isPressed = true;
    setTimeout(() => (isPressed = false));
  };
  const onMouseUp = () => {
    isPressed = false;
    setTimeout(put);
  };
  const onKeyDown = ({ key }: KeyboardEvent) => {
    isPressed = false;
    if (page?.hasFocus() === true) goesByKey(page);
    if (key !== "Tab") return;
    isTab = true;
    setTimeout(() => (isTab = false));
  };
  return new Plugin({
    view: (view) => {
      page = view;
      document.addEventListener("mousedown", onMouseDown, true);
      document.addEventListener("mouseup", onMouseUp, true);
      document.addEventListener("keydown", onKeyDown, true);
      return {
        update: ({ state }, before) => {
          if (!state.selection.eq(before.selection)) isPlaced = true;
        },
        destroy: () => {
          page = null;
          document.removeEventListener("mousedown", onMouseDown, true);
          document.removeEventListener("mouseup", onMouseUp, true);
          document.removeEventListener("keydown", onKeyDown, true);
        },
      };
    },
    props: {
      handleDOMEvents: {
        blur: (view) => {
          isAway = view.hasFocus();
          return false;
        },
        focus: (view) => {
          const isBack = isAway;
          isAway = false;
          // With the mouse, the cursor goes where it is pressed.
          if (isPressed || isBack || !view.editable) return false;
          toLine(view, isPlaced);
          view.focus();
          // Not with the others, which may be on their way to another place in the text.
          if (isTab) view.dispatch(view.state.tr.scrollIntoView());
          setTimeout(put);
          return false;
        },
        mousedown: (view, { button }) => {
          if (button !== 0 || !view.editable || view.hasFocus()) return false;
          view.dom.focus({ preventScroll: true });
          // With no place at all, the editor takes the press for one on what is selected.
          const selection = document.getSelection();
          if (selection?.focusNode === null) selection.collapse(view.dom, 0);
          return false;
        },
      },
    },
  });
}

export const Cursor = Extension.create({
  name: "cursor",
  addProseMirrorPlugins: () => [cursorOnFocus()],
});
