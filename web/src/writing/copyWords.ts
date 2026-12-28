/** Copies a text that the page may not be able to show, so that it can be put anywhere. */

import type { Doc } from "./types";

interface Part {
  type?: string;
  text?: string;
  content?: Part[];
  attrs?: { level?: number };
  marks?: { type: string }[];
}

const INLINE = new Set(["text", "hardBreak", "stop"]);

/** Its words, one paragraph after another, whatever else is in it. */
export function plainWords(text: Doc): string {
  const paragraphs: string[] = [];
  const look = ({ content = [] }: Part) => {
    if (content.some(({ type = "" }) => INLINE.has(type)))
      paragraphs.push(
        content.map((one) => (one.type === "hardBreak" ? "\n" : (one.text ?? ""))).join(""),
      );
    else content.forEach(look);
  };
  look(text);
  return paragraphs.join("\n\n");
}

const TAGS: Record<string, string> = {
  ...{ doc: "", paragraph: "p", blockquote: "blockquote", bulletList: "ul", orderedList: "ol" },
  ...{ listItem: "li", bold: "strong", italic: "em" },
};
const within = (tag: string, html: string) => (tag === "" ? html : `<${tag}>${html}</${tag}>`);
const escaped = (words: string) =>
  words.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function written({ type = "", text = "", content = [], attrs, marks = [] }: Part): string {
  // Come back and the like are not for anyone else.
  const look = marks.flatMap((mark) => TAGS[mark.type] ?? []);
  if (type === "text") return look.reduce((html, tag) => within(tag, html), escaped(text));
  if (type === "stop") return "";
  if (type === "hardBreak") return "<br>";
  if (type === "sceneBreak") return "<hr>";
  const tag = type === "heading" ? (attrs?.level === 2 ? "h3" : "h2") : TAGS[type];
  if (tag === undefined) throw new Error(`no ${type} here`);
  return within(tag, content.map(written).join(""));
}

/**
 * With its headings, lists, and the like, or null if it is not a text as this page knows it. Made
 * without the editor, which the outline does not load.
 */
export function asHtml(text: Doc): string | null {
  try {
    return written(text);
  } catch {
    return null;
  }
}

/** Whether they are on the clipboard now. */
export async function copyWords(text: Doc): Promise<boolean> {
  const plain = plainWords(text);
  try {
    const html = asHtml(text);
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
