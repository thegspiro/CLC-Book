// citeproc with the Chicago style, and what we change in both.
// The browser's own build reads this file without our tsconfig, so it is told of the types here.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./citeproc.d.ts" />
import CSL from "citeproc";
import type { Engine, XmlNode } from "citeproc";
import type { Item } from "./item.ts";
import type { Edition } from "./types.ts";

export const FORMAT = "runs";

// Tags without attributes, which runs.ts reads. The entry of a bibliography carries its item's id.
CSL.Output.Formats[FORMAT] = {
  ...CSL.Output.Formats.html,
  text_escape: (text: string) =>
    text ? text.replace(/&/g, "&#38;").replace(/</g, "&#60;").replace(/>/g, "&#62;") : "",
  bibstart: "",
  bibend: "",
  "@font-style/italic": "<i>%%STRING%%</i>",
  "@font-style/oblique": "<i>%%STRING%%</i>",
  "@font-style/normal": "<noi>%%STRING%%</noi>",
  "@font-variant/small-caps": "<sc>%%STRING%%</sc>",
  "@font-variant/normal": "<nosc>%%STRING%%</nosc>",
  "@font-weight/bold": "<b>%%STRING%%</b>",
  "@font-weight/normal": "<nob>%%STRING%%</nob>",
  "@text-decoration/none": false,
  "@text-decoration/underline": false,
  "@vertical-align/sup": "<sup>%%STRING%%</sup>",
  "@vertical-align/sub": "<sub>%%STRING%%</sub>",
  "@vertical-align/baseline": "<base>%%STRING%%</base>",
  "@bibliography/entry": function (_state, text) {
    return `${this.system_id}\n${text}`;
  },
  "@display/block": (_state, text) => ` ${text}`,
  "@display/left-margin": (_state, text) => text,
  "@display/right-inline": (_state, text) => text,
  "@display/indent": (_state, text) => ` ${text}`,
};
// It would write to the console, which in cli.ts is the answer.
CSL.debug = () => undefined;

export interface Style {
  edition: Edition;
  style: XmlNode;
  locale: XmlNode;
}

function child(node: XmlNode | undefined, name: string): XmlNode {
  const found = node?.children.find((one) => typeof one !== "string" && one.name === name);
  if (found === undefined || typeof found === "string") throw new Error(`the style has no ${name}`);
  return found;
}

/** The style as published, but it does not end a note or leave anything out: we do. */
export function adapted(published: XmlNode): XmlNode {
  const style = structuredClone(published);
  child(child(style, "citation"), "layout").attrs.suffix = "";
  child(child(style, "bibliography"), "layout").children = [
    { name: "text", attrs: { macro: "bibliography-notes" }, children: [] },
  ];
  return style;
}

/** `items` is read whenever the engine meets a new id, so one id must always mean the same item. */
export function makeEngine(style: XmlNode, locale: XmlNode, items: Map<string, Item>): Engine {
  const engine = new CSL.Engine(
    {
      retrieveLocale: () => structuredClone(locale),
      retrieveItem: (id) => items.get(id) ?? { id, type: "document" },
    },
    // The engine writes into the style it is given.
    structuredClone(style),
    "en-US",
    true,
  );
  engine.setOutputFormat(FORMAT);
  return engine;
}

/** The entries in order, as [id, tagged text]. */
export function entries(engine: Engine): [string, string][] {
  const made = engine.makeBibliography();
  if (made === false) return [];
  return made[1].map((entry) => {
    const end = entry.indexOf("\n");
    return [entry.slice(0, end), entry.slice(end + 1)];
  });
}

export type { Engine };
