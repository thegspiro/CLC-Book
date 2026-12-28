/**
 * How the private marks look on the page, and how they behave while someone types, copies, and
 * moves words. styles.css decides which of them each view shows, so that another view changes
 * nothing in the editor. The site's policy allows no style attributes, so all of it is classes.
 */

import { Extension } from "@tiptap/core";
import { isHistoryTransaction } from "@tiptap/pm/history";
import { Fragment, Slice, type Mark, type Node } from "@tiptap/pm/model";
import { Plugin, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { isApple } from "../keyNames";
import { kinds, privateKinds, type PrivateKind } from "./kinds";
import { isWhole, kindOf, markedLines, sectionMarks, type MarkedLine } from "./marking";
import { placeAt } from "./reading";
import { cuts, cutWith, noteTaken, setPasted, take } from "./taken";

// --- the look

const SVG = "http://www.w3.org/2000/svg";
/** The same shapes as in ui/Icon.tsx, filled where those are. */
export const shapes = {
  flag: "M5 18V3h10.5l-2.5 3.5 2.5 3.5H5",
  pencil: "M3.5 16.5l.8-3.6L13.6 3.6l2.8 2.8-9.3 9.3zM11.6 5.6l2.8 2.8",
  star: "M10 2.6l2.3 4.8 5.2.7-3.8 3.6.9 5.2-4.6-2.5-4.6 2.5.9-5.2L2.5 8.1l5.2-.7z",
};

export function markIcon(kind: PrivateKind): SVGSVGElement {
  const { icon } = kinds[kind];
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", `icon icon-${icon}`);
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("viewBox", "0 0 20 20");
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", shapes[icon]);
  svg.append(path);
  return svg;
}

const element = (tag: string, className: string, ...content: (string | globalThis.Node)[]) => {
  const made = document.createElement(tag);
  made.className = className;
  made.append(...content);
  return made;
};

interface Label {
  kind: PrivateKind;
  ids: string[];
  now: boolean;
  /** What a screen reader hears after the name. */
  more: string;
}

/** What begins in a paragraph, one row for each kind. A stop has its box instead. */
function labelsOf({ node, marks }: MarkedLine, isNew: (id: string) => boolean, now: Set<string>) {
  return privateKinds.toReversed().flatMap((kind): Label[] => {
    const own = marks.filter((one) => one.kind === kind && one.on !== "place" && isNew(one.id));
    if (own.length === 0) return [];
    const quoted = own.map(({ words }) => `“${words.slice(0, 60)}”`).join(", ");
    const more = own.some(({ on }) => on === "section")
      ? ": the whole section"
      : isWhole(node, kind)
        ? ""
        : own.length > 1
          ? `, ${own.length} places: ${quoted}`
          : `: ${quoted}`;
    const ids = own.map(({ id }) => id);
    return [{ kind, ids, more, now: ids.some((id) => now.has(id)) }];
  });
}

function labelsDom(labels: Label[]): HTMLElement {
  const group = element("div", "mark-labels");
  group.contentEditable = "false";
  for (const { kind, ids, more, now } of labels) {
    const label = element(
      "span",
      `mark-label mark-label-${kind}${now ? " mark-now" : ""}`,
      markIcon(kind),
      element("span", "mark-name", kinds[kind].name),
      element("span", "sr-only", more),
    );
    label.dataset.marks = ids.join(" ");
    group.append(label);
  }
  return group;
}

function stopDom(id: string, note: string, now: boolean): HTMLElement {
  const box = element("div", `stop-box${now ? " mark-now" : ""}`, markIcon("comeBack"));
  const words = element("span", "stop-words", element("b", "", "Come back here."));
  if (note !== "") words.append(` ${note}`);
  box.append(words);
  box.dataset.marks = id;
  box.contentEditable = "false";
  return box;
}

/** What the editor puts around the words. None of it is in the text itself. */
function lookOf({ doc, selection }: EditorState): DecorationSet {
  const now = new Set(placeAt(doc, selection).marks);
  const known = new Set<string>();
  const isNew = (id: string) => !known.has(id);
  const all: Decoration[] = [];
  const spec = { stopEvent: () => true, ignoreSelection: true };
  doc.forEach((block, pos) => {
    for (const line of markedLines(block)) {
      const { node, offset, marks } = line;
      const from = pos + offset;
      const to = from + node.nodeSize;
      const labels = labelsOf(line, isNew, now);
      if (labels.length > 0) {
        const key = `labels ${JSON.stringify(labels)}`;
        const { name } = node.type;
        const make = () => {
          const dom = labelsDom(labels);
          dom.classList.add(`mark-labels-${name}`);
          return dom;
        };
        all.push(Decoration.widget(from, make, { ...spec, key: `${name} ${key}`, side: 1 }));
      }
      const isOn = (kind: PrivateKind) =>
        isWhole(node, kind) || marks.some((one) => one.on === "section" && one.kind === kind);
      const classes = privateKinds.filter(isOn).map((kind) => `marked-${kind}`);
      if (marks.some(({ id, kind }) => now.has(id) && isOn(kind))) classes.push("marked-now");
      if (labels.length > 1) classes.push(`has-labels-${labels.length}`);
      if (classes.length > 0)
        all.push(Decoration.node(from, to, { class: `marked ${classes.join(" ")}` }));
      for (const { id, note, on } of marks) {
        if (on === "words" && now.has(id)) highlight(node, from + 1, id, all);
        if (on === "place") {
          const isNow = now.has(id);
          all.push(
            Decoration.widget(to, () => stopDom(id, note, isNow), {
              ...{ ...spec, side: -1 },
              key: `stop ${id} ${isNow} ${note}`,
            }),
          );
        }
        known.add(id);
      }
    }
  });
  return DecorationSet.create(doc, all);
}

function highlight(line: Node, start: number, id: string, all: Decoration[]): void {
  line.forEach((node, offset) => {
    if (node.marks.some((mark) => mark.attrs.id === id))
      all.push(
        Decoration.inline(start + offset, start + offset + node.nodeSize, { class: "words-now" }),
      );
  });
}

// --- copying and moving

interface Change {
  /** Which marks go. */
  gone?: (id: string) => boolean;
  /** The note of a mark, or of a section, from the one it has. */
  note?: (id: string, note: string) => string;
}

/** The same without some of its marks, or with other notes. */
export function rewritten(slice: Slice, change: Change): Slice {
  const { gone = () => false, note = (_: string, words: string) => words } = change;
  const noted = <Attrs extends object>(attrs: Attrs & { id?: unknown; note?: unknown }) => ({
    ...attrs,
    note: note(attrs.id as string, attrs.note as string),
  });
  const clean = (nodes: Fragment): Fragment => {
    const kept: Node[] = [];
    nodes.forEach((node) => {
      const isStop = node.type.name === "stop";
      if (isStop && gone(node.attrs.id as string)) return;
      let own = node.mark(
        node.marks
          .filter((mark) => kindOf(mark) === null || !gone(mark.attrs.id as string))
          .map((mark) => (kindOf(mark) === null ? mark : mark.type.create(noted(mark.attrs)))),
      );
      if (isStop) own = own.type.create(noted(own.attrs), null, own.marks);
      if (node.type.name === "heading") {
        const marks = sectionMarks(node)
          .filter(({ id }) => !gone(id))
          .map(noted);
        own = own.type.create({ ...noted(node.attrs), marks }, node.content, own.marks);
      }
      kept.push(own.isText ? own : own.copy(clean(own.content)));
    });
    return Fragment.from(kept);
  };
  // Nothing that is taken out is open at an end, so the slice stays as open as it was.
  return new Slice(clean(slice.content), slice.openStart, slice.openEnd);
}

const everything = () => true;

/** The notes of all marks in a text or a part of one, by their ids. */
function notesIn(content: Fragment): Map<string, string> {
  const notes = new Map<string, string>();
  content.descendants((node) => {
    const own = node.marks.filter((mark) => kindOf(mark) !== null).map(({ attrs }) => attrs);
    if (node.type.name === "stop") own.push(node.attrs);
    if (node.type.name === "heading") own.push(...sectionMarks(node));
    for (const { id, note } of own) notes.set(id as string, note as string);
  });
  return notes;
}

/** On how much of it these marks are. */
function marksSize(content: Fragment, ids: readonly string[]): number {
  let size = 0;
  const has = (one: { id?: unknown }) => ids.includes(one.id as string);
  content.descendants((node) => {
    size += node.nodeSize * node.marks.filter(({ attrs }) => has(attrs)).length;
    if (node.type.name === "stop" && has(node.attrs)) size += 1;
    if (node.type.name === "heading") size += sectionMarks(node).filter(has).length;
  });
  return size;
}

/** For the clipboard, which any program can read: without the notes, which are kept here. */
function withoutNotes(slice: Slice, isCut: boolean): Slice {
  const marks = notesIn(slice.content);
  const notes = Object.fromEntries(marks);
  slice.content.descendants((node) => {
    if (node.type.name === "heading") notes[node.attrs.id as string] = node.attrs.note as string;
  });
  const cut = isCut ? [...marks.keys()] : [];
  if (Object.keys(notes).length > 0) take({ notes, cut, size: marksSize(slice.content, cut) });
  return rewritten(slice, { note: () => "" });
}

/** With the notes again. What a mark in the text says by now is what the rest of it says too. */
function withNotes(slice: Slice, there: ReadonlyMap<string, string>): Slice {
  return rewritten(slice, {
    note: (id, note) => there.get(id) ?? (note === "" ? (noteTaken(id) ?? "") : note),
  });
}

/** An undone paste was none, so the next one is the first. After an undone cut, none is. */
function afterUndo(before: Node, now: Node): void {
  for (const one of cuts()) {
    const more = marksSize(now.content, one.cut) - marksSize(before.content, one.cut);
    if (Math.abs(more) === one.size) setPasted(one, more > 0);
  }
}

/**
 * What is moved, by cutting or dragging, keeps its marks: it is the same words in another place.
 * What is copied has none, or one mark would be to do in two places. So has a second paste.
 */
function moving() {
  let how: "copy" | "cut" | "drag" = "copy";
  const will = (next: typeof how) => () => {
    how = next;
    return false;
  };
  return {
    handleDOMEvents: {
      copy: will("copy"),
      cut: will("cut"),
      dragstart: will("drag"),
      drop: (_: EditorView, event: DragEvent) => {
        how = (isApple ? event.altKey : event.ctrlKey) ? "copy" : "drag";
        return false;
      },
    },
    transformCopied: (slice: Slice) => {
      const was = how;
      how = "copy";
      const own = was === "copy" ? rewritten(slice, { gone: everything }) : slice;
      return withoutNotes(own, was === "cut");
    },
    transformPasted: (slice: Slice, view: EditorView) => {
      const there = notesIn(view.state.doc.content);
      const own = withNotes(slice, there);
      // Dropped, it is still at its old place too, until the next moment.
      if (view.dragging !== null)
        return how === "drag" ? own : rewritten(own, { gone: everything });
      const cut = cutWith(new Set(notesIn(slice.content).keys()));
      if (cut === undefined) return rewritten(own, { gone: (id) => there.has(id) });
      if (cut.isPasted) return rewritten(own, { gone: everything });
      setPasted(cut, true);
      return own;
    },
  };
}

// --- typing

const privateOn = (node: Node | null) =>
  node === null ? [] : node.marks.filter((mark) => kindOf(mark) !== null);
const byId = (marks: readonly Mark[], id: unknown) => marks.find((mark) => mark.attrs.id === id);

/**
 * The marks of words that are being written anew: what was selected had them, and all that is
 * typed in its place is to have them too, until the cursor goes elsewhere.
 */
const anew: Plugin<readonly Mark[]> = new Plugin<readonly Mark[]>({
  state: {
    init: () => [],
    apply: (tr, marks, before, state) => {
      if (!tr.docChanged) return tr.selectionSet ? [] : marks;
      const { $head, empty } = state.selection;
      if (!empty || isHistoryTransaction(tr)) return [];
      const own = privateOn($head.nodeBefore);
      const { from, to, head } = before.selection;
      if (from !== to) {
        const ids = new Set<unknown>();
        before.doc.nodesBetween(from, to, (node) => {
          for (const { attrs } of privateOn(node)) ids.add(attrs.id);
        });
        return own.filter(({ attrs }) => ids.has(attrs.id));
      }
      if (tr.mapping.map(head) !== $head.pos) return [];
      // All of it may have been taken back, letter by letter.
      const isLess = state.doc.content.size < before.doc.content.size;
      return marks.flatMap((mark) => byId(own, mark.attrs.id) ?? (isLess ? [mark] : []));
    },
  },
});

/** What is typed beside marked words is not marked. In a paragraph that is marked whole, it is. */
function notBeside(state: EditorState): Transaction | null {
  const { selection, storedMarks, tr } = state;
  if (storedMarks !== null || !selection.empty) return null;
  const { $head } = selection;
  const { parent, nodeBefore, nodeAfter } = $head;
  if (!parent.isTextblock) return null;
  const marks = $head.marks();
  const going = anew.getState(state) ?? [];
  const kept = marks.filter((mark) => {
    const kind = kindOf(mark);
    if (kind === null || isWhole(parent, kind) || byId(going, mark.attrs.id)) return true;
    return [nodeBefore, nodeAfter].every((node) => node !== null && mark.isInSet(node.marks));
  });
  const more = going.filter((mark) => byId(marks, mark.attrs.id) === undefined);
  if (kept.length === marks.length && more.length === 0) return null;
  return tr.setStoredMarks(more.reduce<readonly Mark[]>((all, mark) => mark.addToSet(all), kept));
}

export const MarkLook = Extension.create({
  name: "markLook",
  addProseMirrorPlugins: () => {
    const plugin: Plugin<DecorationSet> = new Plugin<DecorationSet>({
      state: {
        init: (_, state) => lookOf(state),
        apply: (tr, before, _, state) =>
          tr.docChanged || tr.selectionSet ? lookOf(state) : before,
      },
      appendTransaction: (done, before, state) => {
        if (done.some(isHistoryTransaction)) afterUndo(before.doc, state.doc);
        return notBeside(state);
      },
      props: { decorations: (state) => plugin.getState(state), ...moving() },
    });
    return [anew, plugin];
  },
});
