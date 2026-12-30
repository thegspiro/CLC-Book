/** Copies a text that the page may not be able to show, so that it can be put anywhere. */

import { newId } from "./ids";
import { isFootnote, type FootnoteAttrs, type NeededAttrs } from "./notes/shape";
import {
  anyWords,
  footnoteHtml,
  lineHtml,
  lineText,
  neededHtml,
  plainly,
  type NoteRun,
  type Say,
} from "./notes/words";
import { isPhoto, photoHtml, photoWords, type PhotoAttrs } from "./photos/shape";
import { withoutSuggestions } from "./suggestions/shape";
import { withoutTags } from "./tags/shape";
import { take, takeFor } from "./taken";
import type { Doc } from "./types";

interface Part {
  type?: string;
  text?: string;
  content?: Part[];
  attrs?: { level?: number } | FootnoteAttrs | NeededAttrs | PhotoAttrs;
  marks?: { type: string }[];
}

const INLINE = new Set(["text", "hardBreak", "stop", "footnote", "sourceNeeded"]);

/** The footnotes of a text in order, each with what it says. */
function notesOf(text: Doc, say: Say) {
  const found = new Map<Part, { number: number; runs: readonly NoteRun[] }>();
  const look = (node: Part) => {
    if (node.type === "footnote")
      found.set(node, {
        number: found.size + 1,
        runs: isFootnote(node.attrs) ? say(node.attrs) : [{ text: anyWords(node.attrs) }],
      });
    else node.content?.forEach(look);
  };
  look(text);
  return found;
}

/** Its words, one paragraph after another, whatever else is in it, and then its footnotes. */
export function plainWords(text: Doc, say = plainly): string {
  const notes = notesOf(text, say);
  const paragraphs: string[] = [];
  const look = ({ type, attrs, content = [] }: Part) => {
    if (type === "photo") paragraphs.push(photoWords(attrs));
    else if (content.some(({ type = "" }) => INLINE.has(type)))
      paragraphs.push(
        content
          .map((one) => {
            const note = notes.get(one);
            if (note !== undefined) return `[${note.number}]`;
            return one.type === "hardBreak" ? "\n" : (one.text ?? "");
          })
          .join(""),
      );
    else content.forEach(look);
  };
  look(text);
  if (notes.size > 0)
    paragraphs.push(
      [...notes.values()].map(({ number, runs }) => lineText(number, runs)).join("\n"),
    );
  return paragraphs.join("\n\n");
}

const TAGS: Record<string, string> = {
  ...{ doc: "", paragraph: "p", blockquote: "blockquote", bulletList: "ul", orderedList: "ol" },
  ...{ listItem: "li", bold: "strong", italic: "em" },
};
const within = (tag: string, html: string) => (tag === "" ? html : `<${tag}>${html}</${tag}>`);
const escaped = (words: string) =>
  words.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** The private notes of what is copied, by the ids that it has on the clipboard. */
type Private = Record<string, string>;

function written(node: Part, notes: ReturnType<typeof notesOf>, kept: Private): string {
  const { type = "", text = "", content = [], attrs = {}, marks = [] } = node;
  // Come back and the like are not for anyone else.
  const look = marks.flatMap((mark) => TAGS[mark.type] ?? []);
  if (type === "text") return look.reduce((html, tag) => within(tag, html), escaped(text));
  if (type === "stop") return "";
  if (type === "sourceNeeded") {
    // It is another one from then on, as what is copied in the editor.
    const id = newId();
    const { note } = attrs as NeededAttrs;
    if (note !== "") kept[id] = note;
    return neededHtml(id, note !== "");
  }
  if (type === "footnote" && isFootnote(attrs))
    return footnoteHtml(
      { ...attrs, parts: withoutTags(withoutSuggestions(attrs.parts)) },
      notes.get(node)?.number ?? "?",
    );
  if (type === "hardBreak") return "<br>";
  if (type === "sceneBreak") return "<hr>";
  if (type === "photo" && isPhoto(attrs)) return photoHtml(attrs);
  const tag =
    type === "heading" ? ("level" in attrs && attrs.level === 2 ? "h3" : "h2") : TAGS[type];
  if (tag === undefined) throw new Error(`no ${type} here`);
  return within(tag, content.map((one) => written(one, notes, kept)).join(""));
}

/**
 * With its headings, lists, and the like, or null if it is not a text as this page knows it. Made
 * without the editor, which the outline does not load. The private notes of its marks go to `kept`.
 */
export function asHtml(text: Doc, say = plainly, kept: Private = {}): string | null {
  try {
    const notes = notesOf(text, say);
    const lines = [...notes.values()].map(({ number, runs }) => lineHtml(number, runs));
    return written(text, notes, kept) + lines.join("");
  } catch {
    return null;
  }
}

/** Whether they are on the clipboard now. `userKey` is for whom the private notes are kept. */
export async function copyWords(text: Doc, userKey: string, say = plainly): Promise<boolean> {
  const plain = plainWords(text, say);
  try {
    const kept: Private = {};
    const html = asHtml(text, say, kept);
    if (html === null || typeof ClipboardItem === "undefined")
      await navigator.clipboard.writeText(plain);
    else {
      const blob = (type: string, words: string) => new Blob([words], { type });
      const item = {
        "text/plain": blob("text/plain", plain),
        "text/html": blob("text/html", html),
      };
      await navigator.clipboard.write([new ClipboardItem(item)]);
      // Any program can read the clipboard. This browser has them for when it is pasted.
      if (Object.keys(kept).length > 0) {
        takeFor(userKey);
        take({ notes: kept, cut: {}, pasted: {} });
      }
    }
    return true;
  } catch {
    return false;
  }
}
