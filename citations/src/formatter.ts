// The formatter itself. It is large, with citeproc in it, so index.ts loads it when it is needed.
import { adapted, entries, FORMAT, learn, makeEngine } from "./engine.ts";
import type { Engine, Style } from "./engine.ts";
import { cannotBeLookedUp, plainItem, toItem } from "./item.ts";
import type { Item } from "./item.ts";
import { finished, planned } from "./notes.ts";
import { fromTagged } from "./runs.ts";
import type {
  Edition,
  Entry,
  Footnote,
  FormattedNote,
  Formatter,
  Preview,
  Source,
} from "./types.ts";

/** Formats one source at a time, in an engine that knows no other. */
class Previews {
  readonly #style: Style;
  readonly #items = new Map<string, Item>();
  #engine: Engine;
  #count = 0;

  constructor(style: Style) {
    this.#style = style;
    this.#engine = makeEngine(style.style, style.locale, this.#items);
  }

  /** Whether citeproc can print it. */
  works(source: Source): boolean {
    try {
      this.#write(source.id, (id) => toItem(source, id));
      return true;
    } catch {
      // What an engine knows after an error is not to be trusted.
      this.#engine = makeEngine(this.#style.style, this.#style.locale, this.#items);
      return false;
    }
  }

  of(source: Source): Preview {
    const make = this.works(source) ? toItem : plainItem;
    return {
      ...this.#write(source.id, (id) => make(source, id)),
      left_out: !source.always_listed && cannotBeLookedUp(source, this.#style.edition),
    };
  }

  #write(source: number, make: (id: string) => Item): Omit<Preview, "left_out"> {
    // The engine keeps what it has read of an id, so each preview has a new one.
    this.#count += 1;
    const item = make(`p${this.#count}`);
    // Another source between the two, as the 17th edition shortens more when there is none.
    const between: Item = { id: `b${this.#count}`, type: "book", title: "Between" };
    this.#items.clear();
    this.#items.set(item.id, item);
    this.#items.set(between.id, between);
    const cites = [source, source + 1, source].map((source_id) => ({
      id: "",
      unsure: false,
      parts: [{ type: "source" as const, source_id, locator: null, prefix: "", suffix: "" }],
    }));
    const notes = written(this.#engine, cites, (id) => (id === source ? item : between));
    const entry = entries(this.#engine).find(([id]) => id === item.id)?.[1] ?? "";
    return { full: notes[0]?.runs ?? [], later: notes[2]?.runs ?? [], entry: fromTagged(entry) };
  }
}

function written(
  engine: Engine,
  notes: Footnote[],
  itemOf: (source: number) => Item | undefined,
  uncited: string[] = [],
): FormattedNote[] {
  const { plans, citations } = planned(notes, itemOf);
  const answers = engine.rebuildProcessorState(citations, FORMAT, uncited);
  // citeproc prints this in place of a source that has only a quotation mark for a title, say.
  if (answers.some(([, , text]) => /\[(?:CSL STYLE ERROR|NO_PRINTED_FORM)/.test(text))) {
    throw new Error("a source has no printed form");
  }
  const cited = new Map(answers.map(([, , text], at) => [at, text]));
  return plans.map((plan) => finished(plan, cited));
}

/** What a source holds, to see whether it has changed. */
function content(source: Source): string {
  return JSON.stringify([source.kind, source.fields]);
}

/**
 * Makes items of sources. If citeproc cannot print one, it throws, and everything else would stop
 * with it. So then the one is looked for, and is only its title or name from then on.
 */
class Items {
  readonly #style: Style;
  readonly #broken = new Set<string>();

  constructor(style: Style) {
    this.#style = style;
  }

  make(source: Source): Item {
    const id = String(source.id);
    return this.#broken.has(content(source)) ? plainItem(source, id) : toItem(source, id);
  }

  guard<T>(sources: Source[], action: () => T): T {
    try {
      return action();
    } catch (error) {
      const previews = new Previews(this.#style);
      const broken = sources.filter(
        (source) => !this.#broken.has(content(source)) && !previews.works(source),
      );
      if (broken.length === 0) throw error;
      for (const source of broken) this.#broken.add(content(source));
      return action();
    }
  }
}

/** By id, with each id once, so that nothing depends on how the list came. */
function inOrder(sources: Source[]): Source[] {
  const byId = new Map(sources.map((source) => [source.id, source]));
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

/** Formats chapters. Keeps what it has read of the sources until one of them changes. */
class Chapters {
  readonly #style: Style;
  readonly #make: Items;
  #items = new Map<string, Item>();
  #known = new Map<number, string>();
  #engine: Engine | undefined;

  constructor(style: Style, make: Items) {
    this.#style = style;
    this.#make = make;
  }

  #learn(sources: Source[]): Engine {
    const now = new Map(sources.map((source) => [source.id, content(source)]));
    const last = Math.max(0, ...this.#known.keys());
    const isSame = [...this.#known].every(([id, was]) => now.get(id) === was);
    const added = sources.filter(({ id }) => !this.#known.has(id));
    let engine = this.#engine;
    if (engine && isSame && added.length === 0) return engine;
    // What citeproc has read it does not forget, and it reads in order. Only sources that come
    // after all others can be added with the same result as in a new engine.
    if (!engine || !isSame || added.some(({ id }) => id < last)) {
      this.#items = new Map();
      engine = makeEngine(this.#style.style, this.#style.locale, this.#items);
    }
    // Until it has read them all, there is none to go on with.
    this.#engine = undefined;
    for (const source of sources) {
      const id = String(source.id);
      if (!this.#items.has(id)) this.#items.set(id, this.#make.make(source));
    }
    // All of them from the start. The engine tells apart two people of one name by their given
    // names, and would otherwise do so only from the second call on.
    learn(engine, [...this.#items.keys()]);
    this.#known = now;
    this.#engine = engine;
    return engine;
  }

  format(notes: Footnote[], unordered: Source[]): FormattedNote[] {
    const sources = inOrder(unordered);
    return this.#make.guard(sources, () => {
      const engine = this.#learn(sources);
      // If this throws, the next call begins with a new engine.
      this.#engine = undefined;
      const itemOf = (id: number) => this.#items.get(String(id));
      const result = written(engine, notes, itemOf, [...this.#items.keys()]);
      this.#engine = engine;
      return result;
    });
  }
}

function bibliography(
  { edition, style, locale }: Style,
  make: Items,
  cited: Iterable<number>,
  sources: Source[],
): Entry[] {
  const wanted = new Set(cited);
  const listed = inOrder(sources).filter(
    (source) =>
      source.always_listed || (wanted.has(source.id) && !cannotBeLookedUp(source, edition)),
  );
  return make.guard(listed, () => {
    const items = new Map(listed.map((source) => [String(source.id), make.make(source)]));
    const engine = makeEngine(style, locale, items);
    learn(engine, [...items.keys()]);
    return entries(engine).map(([id, text]) => ({ id: Number(id), runs: fromTagged(text) }));
  });
}

async function readStyle(edition: Edition): Promise<Style> {
  const [style, locale] = await Promise.all([
    edition === "18"
      ? import("../styles/chicago-notes-bibliography.json", { with: { type: "json" } })
      : import("../styles/chicago-notes-bibliography-17th-edition.json", {
          with: { type: "json" },
        }),
    import("../styles/locales-en-US.json", { with: { type: "json" } }),
  ]);
  return {
    edition,
    style: adapted(style.default),
    locale: locale.default,
  };
}

export async function makeFormatter(edition: Edition): Promise<Formatter> {
  const style = await readStyle(edition);
  // An engine takes a moment to make, so each is made when it is first needed.
  let previews: Previews | undefined;
  let chapters: Chapters | undefined;
  const make = new Items(style);
  return {
    preview: (source) => (previews ??= new Previews(style)).of(source),
    chapter: (notes, sources) => (chapters ??= new Chapters(style, make)).format(notes, sources),
    bibliography: (cited, sources) => bibliography(style, make, cited, sources),
  };
}
