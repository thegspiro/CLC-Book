/** Copies a text that the page may not be able to show, so that it can be put anywhere. */

import { DOMSerializer } from "@tiptap/pm/model";
import { schema } from "./schema";
import type { Doc } from "./types";

interface Part {
  type?: string;
  text?: string;
  content?: Part[];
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

/** With its headings, lists, and the like, or null if it is not a text as this page knows it. */
function asHtml(text: Doc): string | null {
  try {
    const page = document.createElement("div");
    const { content } = schema.nodeFromJSON(text);
    page.append(DOMSerializer.fromSchema(schema).serializeFragment(content));
    return page.innerHTML;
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
