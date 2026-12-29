/** Copies a text that the page may not be able to show, so that it can be put anywhere. */

import { isFootnote, type FootnoteAttrs } from "./notes/shape";
import {
  anyWords,
  footnoteHtml,
  lineHtml,
  lineText,
  nobody,
  runsOf,
  type NameOf,
} from "./notes/words";
import type { Doc } from "./types";

interface Part {
  type?: string;
  text?: string;
  content?: Part[];
  attrs?: { level?: number } | FootnoteAttrs;
  marks?: { type: string }[];
}

const INLINE = new Set(["text", "hardBreak", "stop", "footnote", "sourceNeeded"]);

/** The footnotes of a text in order, each with what it says. */
function notesOf(text: Doc, nameOf: NameOf) {
  const found = new Map<Part, { number: number; runs: ReturnType<typeof runsOf> }>();
  const look = (node: Part) => {
    if (node.type === "footnote")
      found.set(node, {
        number: found.size + 1,
        runs: isFootnote(node.attrs)
          ? runsOf(node.attrs.parts, nameOf)
          : [{ text: anyWords(node.attrs) }],
      });
    else node.content?.forEach(look);
  };
  look(text);
  return found;
}

/** Its words, one paragraph after another, whatever else is in it, and then its footnotes. */
export function plainWords(text: Doc, nameOf = nobody): string {
  const notes = notesOf(text, nameOf);
  const paragraphs: string[] = [];
  const look = ({ content = [] }: Part) => {
    if (content.some(({ type = "" }) => INLINE.has(type)))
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

function written(node: Part, notes: ReturnType<typeof notesOf>): string {
  const { type = "", text = "", content = [], attrs = {}, marks = [] } = node;
  // Come back and the like are not for anyone else.
  const look = marks.flatMap((mark) => TAGS[mark.type] ?? []);
  if (type === "text") return look.reduce((html, tag) => within(tag, html), escaped(text));
  if (type === "stop" || type === "sourceNeeded") return "";
  if (type === "footnote" && isFootnote(attrs))
    return footnoteHtml(attrs, notes.get(node)?.number ?? "?");
  if (type === "hardBreak") return "<br>";
  if (type === "sceneBreak") return "<hr>";
  const tag =
    type === "heading" ? ("level" in attrs && attrs.level === 2 ? "h3" : "h2") : TAGS[type];
  if (tag === undefined) throw new Error(`no ${type} here`);
  return within(tag, content.map((one) => written(one, notes)).join(""));
}

/**
 * With its headings, lists, and the like, or null if it is not a text as this page knows it. Made
 * without the editor, which the outline does not load.
 */
export function asHtml(text: Doc, nameOf = nobody): string | null {
  try {
    const notes = notesOf(text, nameOf);
    const lines = [...notes.values()].map(({ number, runs }) => lineHtml(number, runs));
    return written(text, notes) + lines.join("");
  } catch {
    return null;
  }
}

/** Whether they are on the clipboard now. */
export async function copyWords(text: Doc, nameOf = nobody): Promise<boolean> {
  const plain = plainWords(text, nameOf);
  try {
    const html = asHtml(text, nameOf);
    if (html === null || typeof ClipboardItem === "undefined")
      await navigator.clipboard.writeText(plain);
    else {
      const blob = (type: string, words: string) => new Blob([words], { type });
      const item = {
        "text/plain": blob("text/plain", plain),
        "text/html": blob("text/html", html),
      };
      await navigator.clipboard.write([new ClipboardItem(item)]);
    }
    return true;
  } catch {
    return false;
  }
}
