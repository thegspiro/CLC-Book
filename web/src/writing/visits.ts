import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { Transaction } from "@tiptap/pm/state";

let last = 0;
/** Someone has come to a field that is written into the text. */
export const newVisit = () => ++last;

/** The last visit to a note in each editor. */
const visits = new WeakMap<Editor, number>();

/**
 * All that is written into a note in one visit is one step to undo, or it would push out what was
 * done to the text before it.
 */
export function inVisit(editor: Editor, tr: Transaction, visit: number | undefined): void {
  if (visit === undefined) return;
  if (visits.get(editor) !== visit) closeHistory(tr);
  visits.set(editor, visit);
  // The history keeps together what has the same name here, as it does with one composed word.
  tr.setMeta("composition", `note ${visit}`);
}
