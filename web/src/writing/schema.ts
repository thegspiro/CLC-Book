/**
 * What a text can hold. It is exactly what server/clcbook/writing/document.py accepts, so that
 * nothing that is written or pasted here is refused later. What a schema cannot say, such as
 * that no two headings have the same id, repair.ts sees to.
 */

import { getSchema, Mark, Node, type Extensions } from "@tiptap/core";
import { Dropcursor, Gapcursor, UndoRedo } from "@tiptap/extensions";
import { Cursor } from "./cursor";
import { isId } from "./ids";
import { Keys } from "./keys";
import { isKind, privateKinds, type PrivateKind } from "./kinds";
import { Asked } from "./asked";
import { FoundWords } from "./found";
import { markIcon, MarkLook } from "./markLook";
import { HEADING_NOTE_LENGTH, MARK_NOTE_LENGTH, NOTED, noteOf } from "./notes";
import { Notes } from "./notes/commands";
import { Footnote, SourceNeeded } from "./notes/nodes";
import { Photo } from "./photos/node";
import { Repair } from "./repair";
import { suggestion } from "./suggestions/suggestion";
import { KEPT, subheading, TAG, type TagAttrs } from "./tags/shape";
import { statuses } from "./words";

/** Everything that comes from HTML is checked, since any page can put anything on the clipboard. */
const idIn = (element: HTMLElement) => {
  const id = element.getAttribute("data-id");
  return isId(id) ? id : null;
};
const noteIn = (element: HTMLElement, limit: number) =>
  element.hasAttribute("data-noted")
    ? NOTED
    : noteOf(element.getAttribute("data-note") ?? "", limit);
/** In the clipboard there is only a sign that there was a note. See markLook.ts. */
const noteOut = (note: string): Record<string, string> => {
  if (note === "") return {};
  return note === NOTED ? { "data-noted": "" } : { "data-note": note };
};

function sectionMarksIn(element: HTMLElement): object[] {
  try {
    const given = JSON.parse(element.getAttribute("data-marks") ?? "[]") as unknown;
    if (!Array.isArray(given)) return [];
    const seen = new Set<string>();
    return (given as unknown[]).flatMap((entry) => {
      if (typeof entry !== "object" || entry === null) return [];
      const { kind, id, note, noted } = entry as Record<string, unknown>;
      if (!isKind(kind) || seen.has(kind) || !isId(id) || typeof note !== "string") return [];
      seen.add(kind);
      return [{ kind, id, note: noted === true ? NOTED : noteOf(note, MARK_NOTE_LENGTH) }];
    });
  } catch {
    return [];
  }
}

const sectionMarksOut = (marks: { note: string }[]) =>
  JSON.stringify(
    marks.map((one) => (one.note === NOTED ? { ...one, note: "", noted: true } : one)),
  );

const Doc = Node.create({ name: "doc", topNode: true, content: "block+" });
const Text = Node.create({ name: "text", group: "inline" });

// First among the blocks, so that it is what fills an empty place.
const Paragraph = Node.create({
  name: "paragraph",
  priority: 1000,
  group: "block",
  content: "inline*",
  parseHTML: () => [{ tag: "p" }],
  renderHTML: () => ["p", 0],
});

/** Level 1 is a section and level 2 a topic. On the page they are h2 and h3, below the title. */
const Heading = Node.create({
  name: "heading",
  group: "block",
  content: "inline*",
  defining: true,
  addAttributes: () => ({
    level: { default: 1, rendered: false },
    id: { default: null, rendered: false },
    status: { default: "not_started", rendered: false },
    note: { default: "", rendered: false },
    marks: { default: [], rendered: false },
  }),
  parseHTML: () => [
    {
      tag: "h1, h2, h3, h4, h5, h6",
      getAttrs: (element) => {
        const status = element.getAttribute("data-status") ?? "";
        return {
          level: element.getAttribute("data-level") === "2" ? 2 : 1,
          id: idIn(element),
          status: Object.hasOwn(statuses, status) ? status : "not_started",
          note: noteIn(element, HEADING_NOTE_LENGTH),
          marks: sectionMarksIn(element),
        };
      },
    },
  ],
  renderHTML: ({ node }) => {
    const { level, id, status, note, marks } = node.attrs;
    return [
      level === 1 ? "h2" : "h3",
      {
        "data-level": String(level),
        "data-id": id as string,
        "data-status": status as string,
        ...noteOut(note as string),
        ...((marks as object[]).length === 0
          ? {}
          : { "data-marks": sectionMarksOut(marks as { note: string }[]) }),
      },
      0,
    ];
  },
});

const Blockquote = Node.create({
  name: "blockquote",
  group: "block",
  content: "paragraph+",
  defining: true,
  parseHTML: () => [{ tag: "blockquote" }],
  renderHTML: () => ["blockquote", 0],
});

const list = (name: string, tag: "ul" | "ol") =>
  Node.create({
    name,
    group: "block list",
    content: "listItem+",
    parseHTML: () => [{ tag }],
    renderHTML: () => [tag, 0],
  });

const ListItem = Node.create({
  name: "listItem",
  content: "paragraph (paragraph | list)*",
  defining: true,
  parseHTML: () => [{ tag: "li" }],
  renderHTML: () => ["li", 0],
});

const SceneBreak = Node.create({
  name: "sceneBreak",
  group: "block",
  parseHTML: () => [{ tag: "hr" }],
  renderHTML: () => ["hr"],
});

const HardBreak = Node.create({
  name: "hardBreak",
  group: "inline",
  inline: true,
  selectable: false,
  linebreakReplacement: true,
  parseHTML: () => [{ tag: "br" }],
  renderHTML: () => ["br"],
  renderText: () => "\n",
});

/** Bold and italic are the same in the words of a footnote. */
const style = (name: string, tag: "strong" | "em") =>
  Mark.create({
    name,
    parseHTML: () => [{ tag }],
    renderHTML: () => [tag, 0],
  });

const bold = style("bold", "strong");
const italic = style("italic", "em");
export { Text as text, bold, italic };

const ownAttributes = () => ({
  id: { default: null, rendered: false },
  note: { default: "", rendered: false },
});
const ownInHtml = (element: HTMLElement) => {
  const id = idIn(element);
  return id === null ? false : { id, note: noteIn(element, MARK_NOTE_LENGTH) };
};

/** Come back, Re-edit, and I like this, on words. Two kinds may overlap. */
const privateMark = (name: PrivateKind) =>
  Mark.create({
    name,
    // A new paragraph after a marked one is not marked.
    keepOnSplit: false,
    addAttributes: ownAttributes,
    parseHTML: () => [{ tag: `span[data-mark="${name}"]`, getAttrs: ownInHtml }],
    renderHTML: ({ mark }) => [
      "span",
      {
        "data-mark": name,
        "data-id": mark.attrs.id as string,
        ...noteOut(mark.attrs.note as string),
      },
      0,
    ],
  });

const tagIn = (element: HTMLElement): TagAttrs | false => {
  const id = element.getAttribute("data-tag");
  if (!isId(id)) return false;
  const subject_id = Number(element.getAttribute("data-subject") ?? KEPT);
  return {
    id,
    subject_id: Number.isSafeInteger(subject_id) && subject_id > 0 ? subject_id : KEPT,
    sub: subheading(element.getAttribute("data-sub") ?? ""),
    listed: !element.hasAttribute("data-passing"),
  };
};

/** Which person, place, or thing the words are about. Many may be on the same words. */
export const tag = Mark.create({
  name: TAG,
  keepOnSplit: false,
  excludes: "",
  addAttributes: () => ({
    id: { isRequired: true, rendered: false },
    subject_id: { isRequired: true, rendered: false },
    sub: { isRequired: true, rendered: false },
    listed: { isRequired: true, rendered: false },
  }),
  parseHTML: () => [{ tag: "span[data-tag]", getAttrs: tagIn }],
  renderHTML: ({ mark }) => {
    const { id, subject_id, sub, listed } = mark.attrs as TagAttrs;
    const says = {
      "data-subject": String(subject_id),
      ...(sub === "" ? {} : { "data-sub": sub }),
      ...(listed ? {} : { "data-passing": "" }),
    };
    return ["span", { "data-tag": id, ...(subject_id === KEPT ? {} : says) }, 0];
  },
});

/** Come back at a place with no words selected. */
const Stop = Node.create({
  name: "stop",
  group: "inline",
  inline: true,
  atom: true,
  // Selected, it would be gone with the next letter.
  selectable: false,
  addAttributes: ownAttributes,
  parseHTML: () => [{ tag: "span[data-stop]", getAttrs: ownInHtml }],
  renderHTML: ({ node }) => [
    "span",
    {
      "data-stop": "",
      "data-id": node.attrs.id as string,
      ...noteOut(node.attrs.note as string),
    },
  ],
  renderText: () => "",
  // Its box after the paragraph says what it is: see markLook.ts.
  addNodeView:
    () =>
    ({ node }) => {
      const dom = document.createElement("span");
      dom.className = "stop";
      dom.dataset.marks = node.attrs.id as string;
      dom.append(markIcon("comeBack"));
      return { dom };
    },
});

const nodesAndMarks: Extensions = [
  ...[Doc, Text, Paragraph, Heading, Blockquote],
  ...[list("bulletList", "ul"), list("orderedList", "ol"), ListItem],
  ...[SceneBreak, Photo, HardBreak, Stop, Footnote, SourceNeeded],
  ...[bold, italic],
  ...privateKinds.map(privateMark),
  tag,
  suggestion,
];

export const schema = getSchema(nodesAndMarks);

export const extensions: Extensions = [
  ...nodesAndMarks,
  Keys,
  Notes,
  Repair,
  Asked,
  FoundWords,
  MarkLook,
  Cursor,
  UndoRedo,
  Gapcursor,
  Dropcursor.configure({ color: false, width: 3, class: "drop-line" }),
];
