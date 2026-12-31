/** How a photo looks in the text. The site's policy allows no style attributes: all is classes. */

import type { Node } from "@tiptap/pm/model";
import type { NodeView, ViewMutationRecord } from "@tiptap/pm/view";
import { largeOf, type KnownPhoto, type PhotoFacts } from "./facts";
import { captionRuns, sizes, type Caption, type PhotoAttrs } from "./shape";

const element = <Tag extends keyof HTMLElementTagNameMap>(
  tag: Tag,
  className: string,
  ...content: (string | globalThis.Node)[]
): HTMLElementTagNameMap[Tag] => {
  const made = document.createElement(tag);
  if (className !== "") made.className = className;
  made.append(...content);
  return made;
};

/** Said in the place of the picture, or null if that is there. */
export function sayOf(known: KnownPhoto | "none" | null): string | null {
  if (known === null) return "This photo is not here yet.";
  if (known === "none") return "This photo is not among your photos.";
  if (known.removed) return "This photo was removed from your photos.";
  if (known.state === "waits") return "This photo is being prepared. It comes by itself.";
  return known.state === "faulty" ? "This photo cannot be shown." : null;
}

/** The words below a photo in this place, or null for as long as the library's are not known. */
export function captionHere({ caption }: PhotoAttrs, known: KnownPhoto | "none" | null) {
  if (caption !== null) return caption;
  return known === null || known === "none" ? null : known.caption;
}

export const plainCaption = (caption: Caption | null) =>
  (caption ?? []).map(({ text }) => text).join("");

/** What a screen reader hears of it. */
export function photoName(attrs: PhotoAttrs, known: KnownPhoto | "none" | null): string {
  const name = attrs.size === "text" ? "Photo" : `Photo, ${sizes[attrs.size]}`;
  const words = plainCaption(captionHere(attrs, known)).trim();
  return words === "" ? name : `${name}: ${words}`;
}

/** Wider than any page, so that the style only ever makes it smaller. */
const WIDE = 4_000;

/**
 * An empty canvas of the photo's shape: of all there is, only this and a picture keep their shape
 * while they are fitted into the page. It takes no memory, as nothing is drawn on it.
 */
function roomFor(known: KnownPhoto | "none" | null): HTMLCanvasElement {
  const { width, height } = known === null || known === "none" ? {} : known;
  const room = element("canvas", "text-photo-room");
  room.setAttribute("aria-hidden", "true");
  room.width = WIDE;
  room.height = Math.max(1, Math.round((WIDE * (height || 2)) / (width || 3)));
  return room;
}

export class PhotoView implements NodeView {
  readonly dom = element("figure", "text-photo");
  private readonly page = element("p", "text-photo-page", "On a page of its own");
  private readonly frame = element("div", "text-photo-frame");
  private readonly caption = element("figcaption", "");
  private attrs: PhotoAttrs;
  /** What is in the frame, so that a picture that is there stays while other things change. */
  private shown: KnownPhoto | "none" | null | undefined;
  private readonly leave: () => void;

  constructor(
    node: Node,
    private readonly facts: PhotoFacts | null,
  ) {
    this.attrs = node.attrs as PhotoAttrs;
    this.dom.append(this.page, this.frame, this.caption);
    this.draw();
    facts?.want(this.attrs.photo_id);
    this.leave =
      facts?.watch(() => {
        this.draw();
      }) ?? (() => undefined);
  }

  update(node: Node): boolean {
    const attrs = node.attrs as PhotoAttrs;
    if (node.type.name !== "photo" || attrs.photo_id !== this.attrs.photo_id) return false;
    this.attrs = attrs;
    this.draw();
    return true;
  }

  /** All in it is made here, and none of it by the person. */
  ignoreMutation = ({ type }: ViewMutationRecord) => type !== "selection";

  destroy(): void {
    this.leave();
  }

  private draw(): void {
    const { attrs, facts, dom } = this;
    const known = facts?.of(attrs.photo_id) ?? null;
    dom.classList.toggle("text-photo-half", attrs.size === "half");
    this.page.hidden = attrs.size !== "page";
    dom.setAttribute("aria-label", photoName(attrs, known));
    this.drawCaption(known);
    if (facts !== null && known !== this.shown) this.drawFrame(known);
    this.shown = known;
  }

  private drawCaption(known: KnownPhoto | "none" | null): void {
    const { caption, attrs } = this;
    const own = captionHere(attrs, known);
    const words = captionRuns(own ?? []).map(({ text, bold, italic }) => {
      const run = italic ? element("em", "", text) : text;
      return bold ? element("strong", "", run) : run;
    });
    if (own === null) words.push("Photo");
    const credit = known === null || known === "none" ? "" : known.credit;
    if (credit !== "") {
      if (words.length > 0) words.push(" ");
      words.push(element("span", "text-photo-credit", credit));
    }
    caption.replaceChildren(...words);
    caption.hidden = words.length === 0;
  }

  private drawFrame(known: KnownPhoto | "none" | null): void {
    const { frame, facts, attrs } = this;
    const { photo_id } = attrs;
    const say = sayOf(known);
    if (known !== null && known !== "none" && known.state === "waits" && !known.removed)
      facts?.again(photo_id);
    if (say !== null) {
      const isGone = known === "none" || known?.removed === true || known?.state === "faulty";
      this.say(say, isGone ? null : known);
      return;
    }
    const before = this.shown;
    const isThere = frame.querySelector("img") !== null;
    const [image, room] = [frame.querySelector("img"), frame.querySelector("canvas")];
    const isSame =
      isThere &&
      typeof before === "object" &&
      typeof known === "object" &&
      before?.width === known?.width &&
      before?.height === known?.height &&
      before?.file === known?.file;
    if (isSame && image !== null && room !== null) return;
    const picture = element("img", "text-photo-picture");
    picture.alt = ""; // the figure has its name
    picture.setAttribute("loading", "lazy");
    picture.setAttribute("decoding", "async");
    picture.draggable = false; // the whole figure is what is dragged
    picture.addEventListener("error", () => {
      if (!frame.contains(picture)) return;
      this.say("This photo is not here yet. It comes by itself.", known);
      facts?.again(photo_id);
    });
    if (known !== null && known !== "none") picture.src = largeOf(photo_id, known);
    frame.className = "text-photo-frame";
    frame.replaceChildren(roomFor(known), picture);
  }

  /** `room`: in the room that is kept for it, or only as high as the words if there is null. */
  private say(words: string, room: KnownPhoto | "none" | null): void {
    const said = element("p", "text-photo-says", words);
    const keeps = room !== null || this.facts?.of(this.attrs.photo_id) === null;
    this.frame.className = keeps
      ? "text-photo-frame text-photo-waits"
      : "text-photo-frame text-photo-gone";
    this.frame.replaceChildren(...(keeps ? [roomFor(room), said] : [said]));
  }
}
