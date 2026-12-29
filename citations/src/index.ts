// Footnotes and the bibliography in the Chicago style. The browser and the server both run this,
// so that the screen and the printed book say the same.
import { adapted, entries, FORMAT, learn, makeEngine } from "./engine.ts";
import type { Engine, Style } from "./engine.ts";
import { cannotBeLookedUp, toItem } from "./item.ts";
import type { Item } from "./item.ts";
import { ended, finished, planned, started } from "./notes.ts";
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

export { dateWords, parseDate } from "./dates.ts";
export { plain } from "./runs.ts";
export { DATE_FIELDS, NAME_FIELDS, TEXT_FIELDS } from "./types.ts";
export type * from "./types.ts";

/** Formats one source at a time, in an engine that knows no other. */
class Previews {
  readonly #items = new Map<string, Item>();
  readonly #engine: Engine;
  readonly #edition: Edition;
  #count = 0;

  constructor({ style, locale, edition }: Style) {
    this.#engine = makeEngine(style, locale, this.#items);
    this.#edition = edition;
  }

  of(source: Source): Preview {
    // The engine keeps what it has read of an id, so each preview has a new one.
    this.#count += 1;
    const id = `p${this.#count}`;
    // Another source between the two, as the 17th edition shortens more when there is none.
    const between = `b${this.#count}`;
    this.#items.clear();
    const item = toItem(source, id);
    this.#items.set(id, item);
    this.#items.set(between, { id: between, type: "book", title: "Between" });
    const notes = this.#engine.rebuildProcessorState(
      [id, between, id].map((cited, at) => ({
        citationID: `${id}-${at}`,
        citationItems: [{ id: cited }],
        properties: { noteIndex: at + 1 },
      })),
      FORMAT,
      [],
    );
    const entry = entries(this.#engine).find(([of]) => of === id)?.[1] ?? "";
    return {
      full: ended(started(fromTagged(notes[0]?.[2] ?? ""), item)),
      later: ended(started(fromTagged(notes[2]?.[2] ?? ""), item)),
      entry: fromTagged(entry),
      left_out: !source.always_listed && cannotBeLookedUp(source, this.#edition),
    };
  }
}

/** Formats chapters. Keeps what it has read of the sources until one of them changes. */
class Chapters {
  readonly #style: Style;
  readonly #items = new Map<string, Item>();
  readonly #known = new Map<string, string>();
  #engine: Engine;

  constructor(style: Style) {
    this.#style = style;
    this.#engine = makeEngine(style.style, style.locale, this.#items);
  }

  #learn(sources: Source[]): void {
    const now = new Map(
      sources.map((source) => [String(source.id), JSON.stringify([source.kind, source.fields])]),
    );
    const changed = [...this.#known].some(([id, content]) => now.get(id) !== content);
    if (!changed && now.size === this.#known.size) return;
    if (changed) {
      this.#items.clear();
      this.#known.clear();
      this.#engine = makeEngine(this.#style.style, this.#style.locale, this.#items);
    }
    for (const source of sources)
      this.#items.set(String(source.id), toItem(source, String(source.id)));
    for (const [id, content] of now) this.#known.set(id, content);
    // All of them from the start. The engine tells apart two people of one name by their given
    // names, and would otherwise do so only from the second call on.
    learn(this.#engine, [...now.keys()]);
  }

  format(notes: Footnote[], sources: Source[]): FormattedNote[] {
    this.#learn(sources);
    const { plans, citations } = planned(notes, (id) => this.#items.get(String(id)));
    const written = this.#engine.rebuildProcessorState(citations, FORMAT, [...this.#items.keys()]);
    const cited = new Map(written.map(([, , text], at) => [at, text]));
    return plans.map((plan) => finished(plan, cited));
  }
}

function bibliography(
  { edition, style, locale }: Style,
  cited: Iterable<number>,
  sources: Source[],
): Entry[] {
  const wanted = new Set(cited);
  const listed = sources.filter(
    (source) =>
      source.always_listed || (wanted.has(source.id) && !cannotBeLookedUp(source, edition)),
  );
  const items = new Map(
    listed.map((source) => [String(source.id), toItem(source, String(source.id))]),
  );
  const engine = makeEngine(style, locale, items);
  // By number, so that two entries that sort alike are in the same order everywhere.
  learn(
    engine,
    [...items.keys()].sort((a, b) => Number(a) - Number(b)),
  );
  return entries(engine).map(([id, text]) => ({ id: Number(id), runs: fromTagged(text) }));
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

async function makeFormatter(edition: Edition): Promise<Formatter> {
  const style = await readStyle(edition);
  // An engine takes a moment to make, so each is made when it is first needed.
  let previews: Previews | undefined;
  let chapters: Chapters | undefined;
  return {
    preview: (source) => (previews ??= new Previews(style)).of(source),
    chapter: (notes, sources) => (chapters ??= new Chapters(style)).format(notes, sources),
    bibliography: (cited, sources) => bibliography(style, cited, sources),
  };
}

const formatters = new Map<Edition, Promise<Formatter>>();

/** One for each edition, kept. If the style cannot be fetched, the next call tries again. */
export function loadFormatter(edition: Edition): Promise<Formatter> {
  const kept = formatters.get(edition);
  if (kept) return kept;
  const made = makeFormatter(edition);
  formatters.set(edition, made);
  made.catch(() => formatters.delete(edition));
  return made;
}
