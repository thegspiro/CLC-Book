// citeproc with the Chicago style, and what we change in both.
// The type check of web/ reads this file without our tsconfig, so it is told of the types here.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./citeproc.d.ts" />
import CSL from "citeproc";
import type { Engine, TellingApart, XmlNode } from "citeproc";
import type { Item } from "./item.ts";
import { NAME_FIELDS } from "./types.ts";
import type { Edition } from "./types.ts";

export const FORMAT = "runs";

// Tags without attributes, which runs.ts reads. The entry of a bibliography carries its item's id.
CSL.Output.Formats[FORMAT] = {
  ...CSL.Output.Formats.html,
  // Not that of html, which also makes other characters of "²" and of two spaces.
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

// When the short form of two sources is the same, citeproc tries more names and given names until
// they differ. It tries each source against each other, also where only the date differs, which
// names cannot help: 80 newsletters of one name took it 16 seconds.
//
// citeproc asks getAmbiguousCite for the short form of a source, and compares the sources for which
// the answer is the same. Ours gives the same answer as citeproc's for the first two sources that
// share both their names and their short form. For every further one it gives an answer that is like
// no other, so citeproc compares it with none. learn() then gives these what citeproc found for the
// first of the two. They are two, because the style gives an interview its date also in the short
// form if there is another like it. Where citeproc asks how a source looks with given names added,
// ours answers as citeproc's does. Sources with the same short form and different names are all
// compared still, which is slow for a hundred and more: README.md.
interface Alike {
  /** The two of each short form and names. */
  shown: Map<string, string[]>;
  /** The others, each with the first of the two. */
  others: Map<string, string>;
}
const alike = new WeakMap<Engine, Alike>();
const shortForm = CSL.getAmbiguousCite;
CSL.getAmbiguousCite = function (item, disambig, ...rest) {
  // The answer is a key of a plain object, which has a "constructor" of its own: so the sign.
  const form = `=${shortForm.call(this, item, disambig, ...rest)}`;
  const known = alike.get(this);
  // With more arguments it is not asked which sources are alike.
  if (!known || disambig || rest.length > 0) return form;
  const names = NAME_FIELDS.map((field) => (item as Item)[field] ?? null);
  const key = JSON.stringify([form, names]);
  const shown = known.shown.get(key) ?? [];
  known.shown.set(key, shown);
  if (shown.length < 2 && !shown.includes(item.id)) shown.push(item.id);
  const [first] = shown;
  if (first === undefined || shown.includes(item.id)) return form;
  known.others.set(item.id, first);
  return JSON.stringify([key, item.id]); // like no other
};

// citeproc tells sources apart step by step, and adds a little more of a given name with each. Of a
// given name without initials, such as "...", it takes the step back and tries it again for ever.
// Where a step has left everything as it was, so would all that follow: we say it was the last.
const before = new WeakMap<TellingApart, string>();
const { evalScan } = CSL.Disambiguation.prototype;
CSL.Disambiguation.prototype.evalScan = function (maxed) {
  const { base, betterbase, clashes, modeindex, gnameset, gname, initGivens, lists } = this;
  const left = lists.map(([, items]) => items.length);
  const state = [base, betterbase, clashes, modeindex, gnameset, gname, initGivens, left];
  const now = JSON.stringify(state);
  const stuck = before.get(this) === now;
  before.set(this, now);
  evalScan.call(this, maxed || stuck);
};

/** Makes the engine read these sources, beside those it knows. */
export function learn(engine: Engine, ids: string[]): void {
  engine.updateUncitedItems(ids);
  const { registry } = engine.registry;
  for (const [other, first] of alike.get(engine)?.others ?? []) {
    const [to, from] = [registry[other], registry[first]];
    if (to && from) to.disambig = CSL.cloneAmbigConfig(from.disambig);
  }
}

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
  alike.set(engine, { shown: new Map(), others: new Map() });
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
