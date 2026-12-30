/**
 * What another program or page puts on the clipboard, with only what a text here can have: the
 * words, bold, italic, headings, lists, quotes, line breaks, and scene breaks. A photo only if it
 * comes from a text here.
 */

import { isId } from "./ids";
import { FOOTNOTE_TAG, LINES_TAG, NEEDED_TAG } from "./notes/nodes";
import { neededHtml } from "./notes/words";
import { PHOTO_TAG, photoHtml, photoIn } from "./photos/shape";

interface Look {
  bold: boolean;
  italic: boolean;
  /**
   * The ids of the tags on it, with spaces between them. Of one that this browser knows nothing of
   * they are left out when it is pasted: see tags/clipboard.ts.
   */
  tags: string;
  /** What a suggestion on it says, which is checked when it is read. */
  suggestion: string;
}
const PLAIN: Look = { bold: false, italic: false, tags: "", suggestion: "" };
/** Some words that look the same, a line break, or what a text from here has in its place for a
 * footnote or a source that is needed. */
type Part = (Look & { text: string }) | "br" | { sign: string };
type Kind = "ul" | "ol";
type Block =
  | { type: "p"; html: string }
  | { type: "h"; html: string; level: number }
  | { type: "quote"; lines: string[] }
  | { type: "hr" }
  | { type: "photo"; html: string }
  | { type: "list"; kind: Kind; items: Block[][] };

const SKIPPED = new Set(
  "del head title style script noscript template svg math img picture video audio canvas iframe object embed map button input select textarea datalist xml meta link".split(
    " ",
  ),
);
const BLOCKS = new Set(
  "address article aside blockquote body caption center dd details dialog div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr legend li main menu nav ol p pre section summary table tbody td tfoot th thead tr ul".split(
    " ",
  ),
);

const escaped = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const lineOf = (parts: Part[]) =>
  parts
    .map((part) => {
      if (part === "br") return "<br>";
      if ("sign" in part) return part.sign;
      const words = part.italic ? `<em>${escaped(part.text)}</em>` : escaped(part.text);
      const styled = part.bold ? `<strong>${words}</strong>` : words;
      const tags = part.tags === "" ? [] : part.tags.split(" ");
      const tagged = tags.reduce((html, id) => `<span data-tag="${id}">${html}</span>`, styled);
      if (part.suggestion === "") return tagged;
      const says = escaped(part.suggestion).replaceAll('"', "&quot;");
      return `<span data-suggestion="${says}">${tagged}</span>`;
    })
    .join("");

/**
 * What a style is called while it is read. Safari holds also what is only parsed to the rules of
 * the page for styles, and complains of each one, of which Word has thousands.
 */
const STYLE = "data-pasted-style";

const TAG = /<[a-z][^\s/>]*/gi;
/** What is before the name of an attribute, the name, and its value, as a browser reads them. */
const ATTRIBUTE = /([\s/]*)([^\s/>][^\s/>=]*)(\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))?/y;

/** One that this misses, such as after a quote in a comment, is read all the same. */
function withoutStyles(html: string): string {
  let result = "";
  let done = 0;
  TAG.lastIndex = 0;
  while (TAG.test(html)) {
    ATTRIBUTE.lastIndex = TAG.lastIndex;
    for (let found = ATTRIBUTE.exec(html); found !== null; found = ATTRIBUTE.exec(html)) {
      TAG.lastIndex = ATTRIBUTE.lastIndex;
      const [, before = "", name = "", value] = found;
      // Without a value it may be the end of a page's styles, after a quote that is open there.
      if (name.toLowerCase() !== "style" || value === undefined) continue;
      const at = found.index + before.length;
      result += html.slice(done, at) + STYLE;
      done = at + name.length;
    }
  }
  return result + html.slice(done);
}

const styleOf = (element: Element) =>
  element.getAttribute(STYLE) ?? element.getAttribute("style") ?? "";

/** One property of an element's own style, as it was written. */
function styled(element: Element, name: string): string {
  const style = styleOf(element);
  const found = new RegExp(`(?:^|;)\\s*${name}\\s*:([^;]*)`, "i").exec(style);
  return found?.[1]?.trim().toLowerCase() ?? "";
}

function lookOf(element: Element, around: Look): Look {
  const tag = element.localName;
  const weight = styled(element, "font-weight");
  const slant = styled(element, "font-style");
  let { bold, italic, tags } = around;
  const suggestion = element.getAttribute("data-suggestion") ?? around.suggestion;
  const id = element.getAttribute("data-tag");
  if (isId(id) && !tags.includes(id)) tags = `${tags} ${id}`.trim();
  if (tag === "b" || tag === "strong") bold = true;
  if (tag === "i" || tag === "em") italic = true;
  if (weight !== "") bold = /^bold/.test(weight) || Number(weight) >= 600;
  if (slant !== "") italic = /^(italic|oblique)/.test(slant);
  return { bold, italic, tags, suggestion };
}

/** Which list a paragraph from Word belongs to, and how deep in it. Word has no other sign. */
function wordItem(element: Element): { depth: number; kind: Kind } | null {
  const level = /\blevel(\d)/.exec(styled(element, "mso-list"));
  if (level === null) return null;
  const marker =
    [...element.querySelectorAll(`[${STYLE}], [style]`)].find(isMarker)?.textContent ?? "";
  const isNumber = /^\s*\(?([0-9]+|[a-z]{1,5})[.)]/i.test(marker);
  return { depth: Number(level[1]), kind: isNumber ? "ol" : "ul" };
}
const isMarker = (element: Element) => styled(element, "mso-list") === "ignore";

/** A comment, or the mark of one in the text. Those of footnotes stay. */
const isComment = (element: Element) =>
  /(^|\s)(MsoCommentReference|msocomanchor|msocomoff)(\s|$)/i.test(element.className) ||
  /^comment(-list)?$/.test(styled(element, "mso-element"));

/** Word draws a line above these, which is no scene break. */
const isInNotes = (element: Element | null): boolean =>
  element !== null &&
  (/(foot|end)note-list/i.test(styleOf(element)) || isInNotes(element.parentElement));

class Reader {
  readonly blocks: Block[] = [];
  private line: Part[] = [];
  /** Whether a space stands after the last words, and whether one stood before the first. */
  private space = false;
  private began = false;
  /** Whether anything but words within one line was found. */
  hasBlocks = false;
  private pre = false;
  private heading: number | null = null;
  private quote = false;

  read(node: Node, look: Look): void {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) this.text(child.nodeValue ?? "", look);
      else if (child.nodeType === Node.ELEMENT_NODE) this.element(child as Element, look);
    }
  }

  private element(element: Element, around: Look): void {
    const tag = element.localName;
    if (SKIPPED.has(tag) || isMarker(element) || isComment(element)) return;
    if (element.matches(LINES_TAG)) return;
    if (element.matches(FOOTNOTE_TAG)) {
      this.footnote(element);
      return;
    }
    if (element.matches(NEEDED_TAG)) {
      const id = element.getAttribute("data-id") ?? "";
      this.sign(neededHtml(id, element.hasAttribute("data-noted")));
      return;
    }
    const photo = element.matches(PHOTO_TAG) && photoIn(element);
    if (photo !== false) {
      this.end();
      this.hasBlocks = true;
      this.blocks.push({ type: "photo", html: photoHtml(photo) });
      return;
    }
    if (styled(element, "display") === "none" || element.hasAttribute("hidden")) return;
    const look = lookOf(element, around);
    if (tag === "br") {
      if (!element.classList.contains("Apple-interchange-newline")) this.break();
      return;
    }
    if (!BLOCKS.has(tag)) {
      this.read(element, look);
      return;
    }
    this.end();
    this.hasBlocks = true;
    const level = /^h([1-6])$/.exec(tag);
    if (tag === "hr") {
      if (!isInNotes(element)) this.blocks.push({ type: "hr" });
    } else if (tag === "ul" || tag === "ol" || tag === "menu") this.list(element, look);
    else if (level !== null)
      this.within({ heading: Number(level[1]) }, () => {
        this.read(element, look);
      });
    else if (tag === "blockquote" || /^Mso(Intense)?Quote/.test(element.className))
      this.within({ quote: true }, () => {
        this.read(element, look);
      });
    else if (tag === "pre")
      this.within({ pre: true }, () => {
        this.read(element, look);
      });
    else {
      const item = wordItem(element);
      if (item === null) this.read(element, look);
      else this.wordItem(element, look, item);
    }
    this.end();
  }

  private within(change: { heading?: number; quote?: boolean; pre?: boolean }, work: () => void) {
    const { heading, quote, pre } = this;
    if (change.heading !== undefined) this.heading = change.heading;
    if (change.quote !== undefined) this.quote = change.quote;
    if (change.pre !== undefined) this.pre = change.pre;
    work();
    this.end();
    Object.assign(this, { heading, quote, pre });
  }

  private text(text: string, look: Look): void {
    if (this.pre) {
      text.split(/\r\n?|\n/).forEach((line, index) => {
        if (index > 0) this.break();
        this.words(line, look);
      });
      return;
    }
    // As a browser shows it: spaces and line ends are one space, and none at the start or end.
    const joined = text.replaceAll(/[ \t\r\n\f]+/g, " ");
    if (joined.startsWith(" ")) this.space = true;
    const words = joined.replace(/^ | $/g, "");
    if (words === "") return;
    if (this.line.length === 0) this.began = this.space;
    else if (this.space) this.addSpace(look);
    this.words(words, look);
    this.space = joined.endsWith(" ");
  }

  /** What is in it is checked when it is read. See notes/nodes.ts. */
  private footnote(element: Element): void {
    const own = document.createElement("sup");
    own.setAttribute("data-footnote", element.getAttribute("data-footnote") ?? "");
    own.textContent = element.textContent;
    this.sign(own.outerHTML);
  }

  private sign(html: string): void {
    if (this.space && this.line.length > 0) this.addSpace(PLAIN);
    this.line.push({ sign: html });
    this.space = false;
  }

  /** As bold or italic, and with the tags, as what is on both sides of it. */
  private addSpace(look: Look): void {
    const last = this.line.at(-1);
    if (last === undefined || last === "br") return;
    if ("sign" in last) {
      this.words(" ", PLAIN);
      return;
    }
    const [bold, italic] = [last.bold && look.bold, last.italic && look.italic];
    const both = last.tags.split(" ").filter((id) => look.tags.split(" ").includes(id));
    const suggestion = last.suggestion === look.suggestion ? look.suggestion : "";
    this.words(" ", { bold, italic, tags: both.join(" "), suggestion });
  }

  private words(text: string, look: Look): void {
    if (text === "") return;
    const { italic, tags, suggestion } = look;
    const bold = look.bold && this.heading === null; // a heading is bold already
    const last = this.line.at(-1);
    const isSame =
      typeof last === "object" &&
      "text" in last &&
      last.bold === bold &&
      last.italic === italic &&
      last.tags === tags &&
      last.suggestion === suggestion;
    if (isSame) last.text += text;
    else this.line.push({ text, bold, italic, tags, suggestion });
  }

  private break(): void {
    this.space = false;
    if (this.line.length > 0) this.line.push("br");
  }

  /** The words so far are one paragraph. */
  end(): void {
    const parts = this.line;
    this.line = [];
    this.space = false;
    while (parts.at(-1) === "br") parts.pop();
    const hasWords = (part: Part) =>
      part !== "br" && ("sign" in part || /[^\s\u00a0]/.test(part.text));
    if (!parts.some(hasWords)) return;
    const html = lineOf(parts);
    const last = this.blocks.at(-1);
    if (this.heading !== null) this.blocks.push({ type: "h", html, level: this.heading });
    else if (!this.quote) this.blocks.push({ type: "p", html });
    else if (last?.type === "quote") last.lines.push(html);
    else this.blocks.push({ type: "quote", lines: [html] });
  }

  /** The words of an element that is not a block, with no block around them. */
  inline(): string {
    const around = (space: boolean) => (space && this.line.length > 0 ? " " : "");
    return around(this.began) + lineOf(this.line) + around(this.space);
  }

  private list(element: Element, look: Look): void {
    const items: Block[][] = [];
    for (const child of element.children) {
      const inner = new Reader();
      inner.pre = this.pre;
      if (child.localName === "li") {
        inner.read(child, look);
        inner.end();
        if (inner.blocks.length > 0) items.push(inItem(inner.blocks));
        continue;
      }
      // Old pages have a list right in a list. It belongs to the item before it.
      inner.element(child, look);
      inner.end();
      const last = items.at(-1);
      if (last === undefined) items.push(inItem(inner.blocks));
      else last.push(...inItem(inner.blocks, false));
    }
    const kind = element.localName === "ol" ? "ol" : "ul";
    if (items.length > 0) this.blocks.push({ type: "list", kind, items });
  }

  private wordItem(element: Element, look: Look, { depth, kind }: { depth: number; kind: Kind }) {
    const inner = new Reader();
    inner.read(element, look);
    inner.end();
    let blocks = this.blocks;
    for (let level = 1; ; level++) {
      let last = blocks.at(-1);
      if (last?.type !== "list" || (level === depth && last.kind !== kind)) {
        last = { type: "list", kind, items: [] };
        blocks.push(last);
      }
      const item = last.items.at(-1);
      if (level === depth || item === undefined) {
        last.items.push(inItem(inner.blocks));
        return;
      }
      blocks = item;
    }
  }
}

/** What a list item can hold: a paragraph first, then paragraphs and lists. */
function inItem(blocks: Block[], first = true): Block[] {
  const result = blocks.flatMap((block): Block[] => {
    if (block.type === "h") return [{ type: "p", html: block.html }];
    if (block.type === "quote") return block.lines.map((html) => ({ type: "p", html }));
    return block.type === "hr" || block.type === "photo" ? [] : [block];
  });
  if (first && result[0]?.type !== "p") result.unshift({ type: "p", html: "" });
  return result;
}

function written(blocks: Block[], highest: number): string {
  return blocks
    .map((block) => {
      switch (block.type) {
        case "p":
          return `<p>${block.html}</p>`;
        case "h":
          return block.level === highest
            ? `<h2 data-level="1">${block.html}</h2>`
            : `<h3 data-level="2">${block.html}</h3>`;
        case "quote":
          return `<blockquote>${block.lines.map((line) => `<p>${line}</p>`).join("")}</blockquote>`;
        case "hr":
          return "<hr>";
        case "photo":
          return block.html;
        case "list": {
          const items = block.items.map((item) => `<li>${written(item, highest)}</li>`);
          return `<${block.kind}>${items.join("")}</${block.kind}>`;
        }
      }
    })
    .join("");
}

export function cleanHtml(html: string): string {
  const parse = (html: string) => new DOMParser().parseFromString(html, "text/html");
  let page = parse(withoutStyles(html));
  // Then what looked like a tag was words.
  if (page.body.textContent.includes(STYLE)) page = parse(html);
  const reader = new Reader();
  reader.read(page.body, PLAIN);
  if (!reader.hasBlocks) return reader.inline();
  reader.end();
  const levels = reader.blocks.flatMap((block) => (block.type === "h" ? [block.level] : []));
  return written(reader.blocks, Math.min(...levels));
}

/** Whether it was copied here, and so can be taken as it is, with the ids and notes in it. */
export const isOwn = (html: string) => / data-pm-slice="/.test(html) && !/ style="/.test(html);
