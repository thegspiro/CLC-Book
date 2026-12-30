/** Puts right what a schema cannot forbid of suggestions, in the text and in a footnote's words. */

import type { Transaction } from "@tiptap/pm/state";
import { newId } from "../ids";
import { partsOf } from "../tags/reading";
import { withSuggestionsInParts } from "./shape";
import { stretchesOf } from "./suggestion";

/**
 * Takes off those whose words were changed, so that none is ever put over what was written since,
 * and those that were done by hand, so that nothing is different any more.
 * One that stands somewhere else too gets another id there, or neither would be live.
 */
export function suggestionIds(tr: Transaction): void {
  const { doc } = tr;
  const type = doc.type.schema.marks.suggestion;
  if (type === undefined) return;
  const seen = new Set<string>();
  /** For each footnote, what becomes of the suggestions in its parts. */
  const notes = new Map<number, Map<string, string | null>>();
  for (const { look, start, part } of stretchesOf(doc)) {
    const done = look.live.filter(({ gone, words }) => gone.length + words.length === 0);
    const live = look.live.filter((one) => !done.includes(one));
    const renamed = live.filter(({ attrs }) => seen.has(attrs.id));
    for (const { attrs } of live) seen.add(attrs.id);
    if (part === null) {
      for (const [from, to] of [...look.loose, ...done.map(({ on }) => on)])
        tr.removeMark(start + from, start + to, type);
      for (const { attrs, on } of renamed)
        tr.addMark(start + on[0], start + on[1], type.create({ ...attrs, id: newId() }));
      continue;
    }
    if (look.loose.length + done.length + renamed.length === 0) continue;
    const change = notes.get(start) ?? new Map<string, string | null>();
    const stays = new Set(live.map(({ attrs }) => attrs.id));
    for (const id of look.ids) if (!stays.has(id)) change.set(`${part} ${id}`, null);
    for (const { attrs } of renamed) change.set(`${part} ${attrs.id}`, newId());
    notes.set(start, change);
  }
  for (const [pos, change] of notes) {
    const node = doc.nodeAt(pos);
    if (node === null) continue;
    const parts = withSuggestionsInParts(partsOf(node), (own, _, part) => {
      const id = change.get(`${part} ${own.id}`);
      return id === undefined ? own : id === null ? null : { ...own, id };
    });
    tr.setNodeAttribute(pos, "parts", parts);
  }
}
