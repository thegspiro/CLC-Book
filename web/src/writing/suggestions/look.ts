/**
 * How suggestions look on the page, and which one is current. As for the private marks, styles.css
 * decides in which view they are seen, so that another view changes nothing in the editor.
 */

import type { Editor } from "@tiptap/core";
import { isHistoryTransaction } from "@tiptap/pm/history";
import type { Node } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState, type Selection } from "@tiptap/pm/state";
import { Mapping, StepMap } from "@tiptap/pm/transform";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { noteAt } from "../notes/numbers";
import { wordsOf, type NoteRun } from "../notes/words";
import { suggestionsIn, type Suggestion } from "./suggestion";

interface Shown {
  all: DecorationSet;
  now: DecorationSet;
  /** The current one, and where it is, to know the next one by when it is gone. */
  id: string | null;
  at: number;
  /** Until one is chosen, it is the next one after the cursor. */
  isChosen: boolean;
}
const key = new PluginKey<Shown>("suggestions");

/** A space, a comma, and the like are seen only if something is around them. */
const isSmall = (runs: readonly NoteRun[]) => !/[\p{L}\p{N}]/u.test(wordsOf(runs));
const sized = (className: string, runs: readonly NoteRun[]) =>
  isSmall(runs) ? `${className} suggested-small` : className;

function element(tag: string, className: string, ...content: (string | globalThis.Node)[]) {
  const made = document.createElement(tag);
  if (className !== "") made.className = className;
  made.append(...content);
  return made;
}

/** The new words, after those that go. What is said to those who do not see it comes before. */
function newWords({ id, gone, words }: Suggestion): HTMLElement {
  const box = element("span", "suggested");
  box.contentEditable = "false";
  box.dataset.suggested = id;
  // One for both, as hundreds of hidden boxes make every key slower.
  const says = [gone.length > 0 ? "suggested to go" : "", words.length > 0 ? "suggested:" : ""];
  box.append(element("span", "sr-only", ` ${says.filter((one) => one !== "").join(", ")} `));
  if (words.length === 0) return box;
  const runs = words.map(({ text, bold, italic }) => {
    const own = italic === true ? element("em", "", text) : text;
    return bold === true ? element("strong", "", own) : own;
  });
  box.append(element("ins", sized("suggested-new", words), ...runs));
  return box;
}

/** On the side of the cursor where there is no letter, so that this has one beside it. */
function sideAt(doc: Node, at: number): number {
  const $at = doc.resolve(at);
  return $at.nodeBefore?.isText === true ? 1 : -1;
}

const spec = { marks: [], ignoreSelection: true };

function lookOf(doc: Node, list: readonly Suggestion[]): Decoration[] {
  const all: Decoration[] = [];
  let last = -1;
  for (const one of list) {
    const { id, gone, words, from, place } = one;
    if (place.part !== null) {
      if (from !== last) all.push(Decoration.node(from, from + 1, { class: "note-suggested" }));
      last = from;
      continue;
    }
    for (const [from, to] of place.going)
      all.push(
        Decoration.inline(place.start + from, place.start + to, {
          class: sized("suggested-gone", gone),
        }),
      );
    if (gone.length + words.length === 0) continue;
    const at = place.start + place.at;
    const side = sideAt(doc, at);
    const says = JSON.stringify([id, side, gone.length > 0, words]);
    all.push(Decoration.widget(at, () => newWords(one), { ...spec, side, key: says }));
  }
  return all;
}

/** From where to where the blocks are other ones than before, in the old text and in the new. */
interface Between {
  from: number;
  old: number;
  now: number;
}

/** Blocks that were not changed stay the same objects. */
function between(old: Node, now: Node): Between {
  let [from, first] = [0, 0];
  while (
    first < Math.min(old.childCount, now.childCount) &&
    old.child(first) === now.child(first)
  ) {
    from += old.child(first).nodeSize;
    first += 1;
  }
  let [size, last] = [0, 0];
  const most = Math.min(old.childCount, now.childCount) - first;
  while (
    last < most &&
    old.child(old.childCount - 1 - last) === now.child(now.childCount - 1 - last)
  ) {
    size += old.child(old.childCount - 1 - last).nodeSize;
    last += 1;
  }
  return { from, old: old.content.size - size, now: now.content.size - size };
}

/**
 * The same look after a change. Only what is in other blocks is made again, so that a letter in a
 * text with hundreds of suggestions is drawn as quickly as in one without.
 */
function lookAfter(
  before: Shown,
  old: Node,
  now: Node,
  id: string | null,
): Omit<Shown, "at" | "isChosen"> {
  const changed = between(old, now);
  const isIn = ({ from }: Suggestion, to: number) => from >= changed.from && from < to;
  const outside = (doc: Node, to: number) =>
    suggestionsIn(doc)
      .filter((one) => !isIn(one, to))
      .map((one) => one.id);
  const [were, are] = [outside(old, changed.old), outside(now, changed.now)];
  // One can come back or go in a block that is as before, if it stood in another one too.
  if (were.length !== are.length || were.some((one, index) => one !== are[index]))
    return {
      all: DecorationSet.create(now, lookOf(now, suggestionsIn(now))),
      now: nowOf(now, id),
      id,
    };
  const map = new StepMap([changed.from, changed.old - changed.from, changed.now - changed.from]);
  const mapping = new Mapping([map]);
  const fresh = suggestionsIn(now).filter((one) => isIn(one, changed.now));
  const isNow = before.id === id && !fresh.some((one) => one.id === id);
  return {
    all: before.all.map(mapping, now).add(now, lookOf(now, fresh)),
    now: isNow ? before.now.map(mapping, now) : nowOf(now, id),
    id,
  };
}

/** On the words that go, and right before the new ones, which are no words of the text. */
function nowOf(doc: Node, id: string | null): DecorationSet {
  const one = suggestionsIn(doc).find((suggestion) => suggestion.id === id);
  if (one === undefined) return DecorationSet.empty;
  const { from, to, place } = one;
  const now = { class: "suggested-now" };
  if (place.part !== null) return DecorationSet.create(doc, [Decoration.node(from, to, now)]);
  const at = place.start + place.at;
  const before = () => {
    const sign = element("span", "suggested-now");
    sign.contentEditable = "false";
    return sign;
  };
  const side = sideAt(doc, at);
  return DecorationSet.create(doc, [
    ...place.going.map(([from, to]) =>
      Decoration.inline(place.start + from, place.start + to, now),
    ),
    Decoration.widget(at, before, { ...spec, side: side - 0.5, key: `now ${id} ${side}` }),
  ]);
}

/** Those that the cursor is in or beside, also in the words of the footnote before it. */
function touched(doc: Node, selection: Selection): string[] {
  const { head } = selection;
  const note = noteAt({ doc, selection });
  return suggestionsIn(doc)
    .filter(({ place: { start, on, part } }) =>
      part === null ? start + on[0] <= head && head <= start + on[1] : note?.pos === start,
    )
    .map(({ id }) => id);
}

/** The one with that id, or if it is gone the next one after it, and after the last the first. */
function currentOf(doc: Node, id: string | null, at: number): Suggestion | null {
  const list = suggestionsIn(doc);
  return (
    list.find((one) => one.id === id) ?? list.find(({ from }) => from >= at) ?? list[0] ?? null
  );
}

export function suggestionLook(): Plugin[] {
  const shown = new Plugin<Shown>({
    key,
    state: {
      init: (_, { doc, selection }) => {
        const now = currentOf(doc, null, selection.head);
        return {
          ...{ all: DecorationSet.create(doc, lookOf(doc, suggestionsIn(doc))), isChosen: false },
          ...{ now: nowOf(doc, now?.id ?? null), id: now?.id ?? null },
          at: now?.from ?? selection.head,
        };
      },
      apply: (tr, before, { doc: old }, { doc, selection }) => {
        const asked = tr.getMeta(key) as string | undefined;
        if (!tr.docChanged && !tr.selectionSet && asked === undefined) return before;
        let { id, isChosen } = before;
        let at = tr.mapping.map(before.at, -1);
        if (asked !== undefined) [id, isChosen] = [asked, true];
        else if (tr.docChanged && isHistoryTransaction(tr)) {
          // Whoever takes a decision back sees what it was about.
          const were = new Set(suggestionsIn(old).map((one) => one.id));
          id = suggestionsIn(doc).find((one) => !were.has(one.id))?.id ?? id;
        } else if (tr.selectionSet) {
          const here = touched(doc, selection);
          if (here.length > 0) isChosen = true;
          if (here.length > 0 && (id === null || !here.includes(id))) id = here.at(-1) ?? id;
        }
        if (!isChosen) [id, at] = [null, selection.head];
        const now = currentOf(doc, id, at);
        const next = now?.id ?? null;
        const isSame = next === before.id;
        return {
          ...(tr.docChanged
            ? lookAfter(before, old, doc, next)
            : { all: before.all, now: isSame ? before.now : nowOf(doc, next), id: next }),
          ...{ at: now?.from ?? at, isChosen },
        };
      },
    },
    props: { decorations: (state) => key.getState(state)?.all },
  });
  const now = new Plugin({ props: { decorations: (state) => key.getState(state)?.now } });
  return [shown, now];
}

/** The one that is decided on next. */
export function currentIn(state: EditorState): Suggestion | null {
  const id = key.getState(state)?.id;
  return suggestionsIn(state.doc).find((one) => one.id === id) ?? null;
}

/** Makes this one current. The cursor stays where it is. */
export function choose({ view }: Editor, id: string): void {
  view.dispatch(view.state.tr.setMeta(key, id));
}

/** What of the current one is seen on the page. */
export const elementsOf = ({ view, state }: Editor): Element[] => {
  const id = currentIn(state)?.id ?? "";
  return [...view.dom.querySelectorAll(`.suggested-now, [data-suggested="${id}"]`)];
};

/** Whether the person has got to the current one, and it is not only the next after the cursor. */
export const isChosen = (state: EditorState) => key.getState(state)?.isChosen === true;
