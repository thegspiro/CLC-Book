/**
 * How the private marks look on the page, and how they behave while someone types, copies, and
 * moves words. styles.css decides which of them each view shows, so that another view changes
 * nothing in the editor. The site's policy allows no style attributes, so all of it is classes.
 */

import { Extension, type Editor } from "@tiptap/core";
import { isHistoryTransaction } from "@tiptap/pm/history";
import { Fragment, Slice, type Mark, type Node } from "@tiptap/pm/model";
import { Plugin, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { isApple } from "../keyNames";
import { kinds, privateKinds, type PrivateKind } from "./kinds";
import { isWhole, kindOf, markedLines, sectionMarks, type MarkedLine } from "./marking";
import { NOTED } from "./notes";
import { withNewIds } from "./notes/clipboard";
import { isTakenOut, isTypedOver, keptOver, ownOn, plainPaste, written } from "./put";
import { placeAt } from "./reading";
import { renamedSuggestions, withoutSuggestions } from "./suggestions/clipboard";
import { suggestionLook } from "./suggestions/look";
import { DECIDED } from "./suggestions/shape";
import { onlyIds, renamedTags, saidByTags, withTagsAgain } from "./tags/clipboard";
import { tagLook } from "./tags/look";
import { tagsAround, tagsIn } from "./tags/reading";
import { TAG } from "./tags/shape";
import { allTaken, cuts, cutWith, noteTaken, setPasted, take } from "./taken";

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
      if (isStop || node.type.name === "sourceNeeded")
        own = own.type.create(noted(own.attrs), null, own.marks);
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

/** Those of its sections, and of the sources that are needed, too. */
function allNotesIn(content: Fragment): Map<string, string> {
  const notes = notesIn(content);
  content.descendants((node) => {
    if (node.type.name === "heading" || node.type.name === "sourceNeeded")
      notes.set(node.attrs.id as string, node.attrs.note as string);
  });
  return notes;
}

/** On how much of it each mark and each tag is. */
function sizesIn(content: Fragment): Map<string, number> {
  const sizes = new Map<string, number>();
  const add = (id: unknown, size: number) =>
    sizes.set(id as string, (sizes.get(id as string) ?? 0) + size);
  content.descendants((node) => {
    for (const mark of node.marks) if (kindOf(mark) !== null) add(mark.attrs.id, node.nodeSize);
    if (node.type.name === "stop") add(node.attrs.id, 1);
    if (node.type.name === "heading") for (const { id } of sectionMarks(node)) add(id, 1);
  });
  for (const [id, { size }] of tagsIn(content)) add(id, size);
  return sizes;
}

/** For the clipboard, which any program can read: that there are notes and tags, kept here. */
function withoutNotes(slice: Slice, how: "copy" | "cut" | "drag"): Slice {
  const notes = Object.fromEntries(allNotesIn(slice.content));
  const tags = saidByTags(slice);
  // Of what is copied only the tags are left, and they have ids of their own by now.
  const cut = how === "drag" ? {} : Object.fromEntries(sizesIn(slice.content));
  if (Object.keys({ ...notes, ...tags }).length > 0) take({ notes, tags, cut, pasted: {} });
  return onlyIds(rewritten(slice, { note: (_, note) => (note === "" ? "" : NOTED) }));
}

/**
 * With the notes again. What a mark in the text says by now is what the rest of it says too. If
 * one is not known here, because it was cut in another browser, `onMissing` tells of it.
 */
function withNotes(slice: Slice, there: ReadonlyMap<string, string>, onMissing: () => void): Slice {
  return rewritten(slice, {
    note: (id, own) => {
      const note = there.get(id) ?? (own === NOTED ? noteTaken(id) : own);
      if (note === undefined) onMissing();
      return note ?? "";
    },
  });
}

const here = () => location.pathname;

/** An undone paste was none, so the next one is the first. After an undone cut, none is. */
function afterUndo(before: Node, now: Node): void {
  const [was, is] = [sizesIn(before.content), sizesIn(now.content)];
  for (const one of cuts()) {
    const pasted = { ...one.pasted };
    for (const [id, size] of Object.entries(one.cut)) {
      const rest = was.get(id) ?? 0;
      const more = (is.get(id) ?? 0) - rest;
      if (more === -size) Reflect.deleteProperty(pasted, id);
      else if (more === size) pasted[id] ??= { at: here(), rest };
    }
    if (JSON.stringify(pasted) !== JSON.stringify(one.pasted)) setPasted(one, pasted);
  }
}

/**
 * What was pasted and is deleted again can be pasted once more, or its notes would be lost. They
 * are then as they were last, also those of sections without a mark.
 */
function afterDeleting(done: readonly Transaction[], before: Node, now: Node): void {
  const went = new Set<string>();
  for (const { mapping, docs } of done)
    mapping.maps.forEach((map, index) => {
      map.forEach((from, to) => {
        const old = to > from ? docs[index]?.slice(from, to).content : undefined;
        if (old === undefined) return;
        for (const id of [...allNotesIn(old).keys(), ...tagsIn(old).keys()]) went.add(id);
      });
    });
  if (went.size === 0) return;
  const sizes = sizesIn(now.content);
  const last = allNotesIn(before.content);
  for (const one of allTaken()) {
    const all = Object.entries(one.pasted);
    const kept = all.filter(
      ([id, { at, rest }]) => at !== here() || !went.has(id) || (sizes.get(id) ?? 0) > rest,
    );
    const isNewer = Object.entries(one.notes).some(
      ([id, note]) => went.has(id) && last.has(id) && last.get(id) !== note,
    );
    if (kept.length < all.length || isNewer) setPasted(one, Object.fromEntries(kept), last);
  }
}

/** What of a paste stayed in another browser. */
export type Missing = "notes" | "tags" | "pictures";

/** What is pasted, with the marks and tags that it is to have. */
function pastedHere(slice: Slice, { state, dom }: EditorView): Slice {
  const { doc, selection } = state;
  const there = allNotesIn(doc.content);
  const marks = notesIn(slice.content);
  const tags = tagsIn(slice.content);
  const ids = new Set([...marks.keys(), ...tags.keys()]);
  let isMissing = false as boolean;
  let isTagMissing = false as boolean;
  const known = cutWith(ids);
  const cut = Object.fromEntries(sizesIn(slice.content));
  // What is selected goes with the paste.
  const [all, selected] = [sizesIn(doc.content), sizesIn(selection.content().content)];
  const pasted = { ...known?.pasted };
  const gone = new Set<string>();
  for (const id of ids) {
    const before = pasted[id];
    const rest = (all.get(id) ?? 0) - (selected.get(id) ?? 0);
    if (before !== undefined && (before.at !== here() || rest > before.rest)) gone.add(id);
    else pasted[id] = { at: here(), rest };
  }
  const noted = withNotes(rewritten(slice, { gone: (id) => gone.has(id) }), there, () => {
    isMissing = true;
  });
  const own = withTagsAgain(noted, tagsIn(doc.content), () => {
    isTagMissing = true;
  });
  if (known !== undefined) setPasted(known, pasted, there);
  else if (ids.size > 0) {
    // Cut in another browser, or too long ago. From here on it is like one that was cut here.
    const were = allNotesIn(slice.content);
    const notes = [...allNotesIn(own.content)].filter(
      ([id, note]) => note !== "" || were.get(id) === "",
    );
    take({ notes: Object.fromEntries(notes), tags: saidByTags(own), cut, pasted });
  }
  if (isMissing || isTagMissing) {
    const detail: Missing = isMissing ? "notes" : "tags";
    dom.dispatchEvent(new CustomEvent("notesmissing", { bubbles: true, detail }));
  }
  // A tag that is here already, or in another chapter, is another one for the same record.
  return renamedTags(renamedSuggestions(own, state), (id) => gone.has(id));
}

/**
 * What is moved, by cutting or dragging, keeps its marks: it is the same words in another place.
 * What is copied has none, or one mark would be to do in two places. So has a second paste. Tags
 * stay in every case, but a copy of one is another tag for the same record. Suggestions are moved,
 * and are not copied.
 */
function moving() {
  let how: "copy" | "cut" | "drag" = "copy";
  const plain = plainPaste();
  const will = (next: typeof how) => () => {
    how = next;
    return false;
  };
  return {
    ...plain.props,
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
      const own =
        was === "copy"
          ? renamedTags(withNewIds(withoutSuggestions(rewritten(slice, { gone: everything }))))
          : slice;
      return withoutNotes(own, was);
    },
    transformPasted: (slice: Slice, view: EditorView) => {
      if (plain.isPlain()) return slice;
      if (view.dragging === null) return pastedHere(slice, view);
      // Dropped, it is still at its old place too, until the next moment.
      const own =
        how === "drag" ? slice : withoutSuggestions(rewritten(slice, { gone: everything }));
      const { content } = view.state.doc;
      const tagged = withTagsAgain(own, tagsIn(content), () => undefined);
      const noted = withNotes(tagged, allNotesIn(content), () => undefined);
      return how === "drag" ? noted : renamedTags(noted);
    },
  };
}

// --- typing

const byId = (marks: readonly Mark[], { type, attrs: { id } }: Mark) =>
  marks.find((mark) => mark.type === type && mark.attrs.id === id);

/**
 * The marks of words that are being written anew: what was selected had them, and all that is
 * typed in its place is to have them too, until the cursor goes elsewhere. See keptOver.
 */
export const anew: Plugin<readonly Mark[]> = new Plugin<readonly Mark[]>({
  state: {
    init: () => [],
    apply: (tr, marks, before, state) => {
      if (!tr.docChanged) return tr.selectionSet ? [] : marks;
      const { $head, empty } = state.selection;
      if (!empty || isHistoryTransaction(tr) || tr.getMeta(DECIDED) === true) return [];
      const own = ownOn($head.nodeBefore);
      const { from, to, head } = before.selection;
      if (from !== to) {
        if (!isTakenOut(tr, before)) return [];
        const kept = keptOver(before.doc, from, to);
        return isTypedOver(tr, before, state)
          ? kept
          : kept.filter((mark) => byId(own, mark) !== undefined);
      }
      if (tr.mapping.map(head) !== $head.pos) return [];
      // All of it may have been taken back, letter by letter.
      const isLess = state.doc.content.size < before.doc.content.size;
      return marks.flatMap((mark) => byId(own, mark) ?? (isLess ? [mark] : []));
    },
  },
});

/**
 * What is typed beside marked words is not marked. In a paragraph that is marked whole, it is. In
 * the middle of a tag that goes over several paragraphs, it is tagged.
 */
export function notBeside(state: EditorState): Transaction | null {
  const { selection, storedMarks, tr } = state;
  if (storedMarks !== null || !selection.empty) return null;
  const { $head } = selection;
  const { parent, nodeBefore, nodeAfter } = $head;
  if (!parent.isTextblock) return null;
  const marks = $head.marks();
  const going = anew.getState(state) ?? [];
  const around = tagsAround($head);
  const kept = marks.filter((mark) => {
    const kind = kindOf(mark);
    const isTag = mark.type.name === TAG;
    if (byId(going, mark) || (isTag && byId(around, mark))) return true;
    if (!isTag && (kind === null || isWhole(parent, kind))) return true;
    return [nodeBefore, nodeAfter].every((node) => node !== null && mark.isInSet(node.marks));
  });
  const more = [...going, ...around].filter((mark) => byId(marks, mark) === undefined);
  if (kept.length === marks.length && more.length === 0) return null;
  return tr.setStoredMarks(more.reduce<readonly Mark[]>((all, mark) => mark.addToSet(all), kept));
}

/** For a text that was only just opened: what is typed first is beside its first words too. */
export function startBeside({ state, view }: Editor): void {
  const tr = notBeside(state);
  if (tr !== null) view.dispatch(tr);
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
        else afterDeleting(done, before.doc, state.doc);
        return notBeside(state);
      },
      props: { decorations: (state) => plugin.getState(state), ...moving() },
    });
    return [anew, written, tagLook(), ...suggestionLook(), plugin];
  },
});
