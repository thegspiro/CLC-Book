// The parts of a footnote put together as one text. citeproc writes only the citations in it.
import type { Citation, CitationItem } from "citeproc";
import type { Item } from "./item.ts";
import { BEGINS, fromTagged, guarded, joined, NOWHERE, opaque, plain } from "./runs.ts";
import type {
  Footnote,
  FormattedNote,
  Locator,
  LocatorType,
  Run,
  SourcePart,
  WordsPart,
} from "./types.ts";

// One, and more than one.
const LABELS: Record<Exclude<LocatorType, "page" | "time">, [string, string]> = {
  chapter: ["chap.", "chaps."],
  section: ["sec.", "secs."],
  number: ["no.", "nos."],
  volume: ["vol.", "vols."],
};
const ITS_LABEL: Record<LocatorType, RegExp> = {
  page: /^/,
  time: /^at\b/i,
  chapter: /^chap/i,
  section: /^sec/i,
  number: /^(?:no|nos|number|numbers)\b/i,
  volume: /^vol/i,
};

// 5 | 45-47 | xii, 3 & 12a | 45n3
const NUMBERS =
  /^(?:[a-z]?\d+[a-z]?(?:n\d+)?|[ivxlcdm]+)(?: ?[-–,;&] ?(?:[a-z]?\d+[a-z]?(?:n\d+)?|[ivxlcdm]+))*$/i;

/** Where in a source, in words, as "chap. IV". Only what is asked for is added to what was typed. */
function locatorWords({ type, value }: Locator): string {
  const typed = value.trim();
  const numbers = NUMBERS.test(typed);
  let words = typed;
  if (type !== "time") words = typed.replace(numbers ? /-/g : /(?<=\d)-(?=\d)/g, "–");
  if (type === "page" || ITS_LABEL[type].test(typed)) return words;
  if (type === "time") return `at ${words}`;
  return `${LABELS[type][numbers && /[-–,;&]/.test(typed) ? 1 : 0]} ${words}`;
}

type Piece =
  | { words: Run[] }
  // Sources that follow each other: the number of their citation, and what each source in it is
  // that can begin with that ("letter to Ann Doe").
  | { citation: number; genres: string[] }
  | { missing: SourcePart };

export interface PlannedNote {
  id: string;
  pieces: Piece[];
}

function wordRuns(part: WordsPart): Run[] {
  return part.content.map((node) => {
    const has = (type: string) => node.marks?.some((mark) => mark.type === type) === true;
    return {
      text: node.text,
      ...(has("italic") ? { italic: true } : {}),
      ...(has("bold") ? { bold: true } : {}),
    };
  });
}

// These print the volume of a source by themselves, a chapter only in its first citation.
const VOLUME_PRINTED = ["book", "document", "manuscript"];

function printsVolume(source: Item, isFirst: boolean): boolean {
  if (source.volume === undefined) return false;
  return VOLUME_PRINTED.includes(source.type) || (source.type === "chapter" && isFirst);
}

/** Whether a place says no more than the volume of the source: "3" or "vol. 3" in volume 3. */
function isItsVolume({ type, value }: Locator, source: Item): boolean {
  if (type !== "volume" || typeof source.volume !== "string") return false;
  const words = (volume: string) => locatorWords({ type, value: volume }).toLowerCase();
  return words(guarded(value.trim())) === words(source.volume);
}

function citationItem(part: SourcePart, source: Item, isFirst: boolean): CitationItem {
  const item: CitationItem = { id: source.id };
  const place = part.locator?.value.trim() ? part.locator : null;
  if (printsVolume(source, isFirst) && (!place || isItsVolume(place, source))) {
    // With no place in it the style ends in a bare "3" for the volume. With one it has "vol. 3".
    item.locator = NOWHERE;
    item.label = "chapter";
  } else if (place) {
    const { type, value } = place;
    if (type === "page" && NUMBERS.test(value.trim())) {
      item.locator = guarded(value.trim());
      item.label = "page";
    } else {
      // citeproc would read labels out of the text, and it drops the one of "chap. IV". So it is
      // given the words with their label. Of a chapter in words it prints no label itself.
      item.locator = opaque(locatorWords(place));
      item.label = "chapter";
    }
  }
  const prefix = part.prefix.trim() === "" ? "" : guarded(part.prefix).replace(/\S$/, "$& ");
  // citeproc gives a first word a capital letter only where nothing is before it.
  if (canBeginWithGenre(source)) item.prefix = `${prefix}${BEGINS}`;
  else if (prefix !== "") item.prefix = prefix;
  if (part.suffix.trim() !== "") item.suffix = guarded(part.suffix);
  return item;
}

function canBeginWithGenre(source: Item): boolean {
  return typeof source.genre === "string" && source.author === undefined;
}

// What is typed with a capital letter keeps it ("Easter sermon"), if it is not one of these.
const COMMON =
  /^(?:article|book|brochure|bulletin|card|certificate|charter|constitution|diary|documents?|email|essay|film|flyer|interview|journal|leaflet|lecture|letters?|list|manuscript|map|memo|memorandum|minutes|newsletter|notes?|pamphlet|photographs?|postcard|program|recording|records?|register|reports?|sermon|speech|talk|telegram|typescript|unpublished|video|website)$/i;

/** Puts out what citeproc wrote, with what a source is written large only where a sentence begins. */
function citedRuns(tagged: string, genres: string[], begins: boolean): Run[] {
  let at = 0;
  // Before the place that is none stands a comma, which can be inside quotation marks.
  const printed = tagged.replace(
    /(?:,((?:[”’]|<\/[a-z]+>)*))? ?(?<!\ue700)\ue702/g,
    (_, closing = "") => String(closing),
  );
  const text = printed.replace(
    /(?<!\ue700)\ue701 ?([\p{L}]*)/gu,
    (_, word: string, offset: number) => {
      const genre = genres[at++] ?? "";
      if (word === "" || !genre.toLowerCase().startsWith(word.toLowerCase())) return word;
      const rest = word.slice(1);
      if (begins && offset === 0) return word.charAt(0).toUpperCase() + rest;
      const small = COMMON.test(word) || !genre.startsWith(word.charAt(0).toUpperCase());
      return small ? word.charAt(0).toLowerCase() + rest : word;
    },
  );
  return fromTagged(text);
}

/** What to ask of citeproc for these notes, and where its answers go. */
export function planned(
  notes: Footnote[],
  itemOf: (source: number) => Item | undefined,
): { plans: PlannedNote[]; citations: Citation[] } {
  const citations: Citation[] = [];
  const seen = new Set<string>();
  const plans = notes.map((note, at): PlannedNote => {
    const cites = note.parts.some((part) => part.type === "source");
    const pieces: Piece[] = [];
    for (const part of note.parts) {
      const last = pieces.at(-1);
      if (part.type === "words") {
        const words = wordRuns(part);
        // Only a space between two sources is no words: they follow each other.
        if (cites && plain(words).trim() === "") continue;
        if (last && "words" in last) last.words.push(...words);
        else pieces.push({ words });
        continue;
      }
      const item = itemOf(part.source_id);
      if (item === undefined) {
        pieces.push({ missing: part });
        continue;
      }
      const isFirst = !seen.has(item.id);
      seen.add(item.id);
      if (last && "citation" in last) {
        citations[last.citation]?.citationItems.push(citationItem(part, item, isFirst));
        if (canBeginWithGenre(item)) last.genres.push(String(item.genre));
      } else {
        const genres = canBeginWithGenre(item) ? [String(item.genre)] : [];
        pieces.push({ citation: citations.length, genres });
        citations.push({
          citationID: `c${citations.length}`,
          citationItems: [citationItem(part, item, isFirst)],
          properties: { noteIndex: at + 1 },
        });
      }
    }
    return { id: note.id, pieces };
  });
  return { plans, citations };
}

const SENTENCE_END = /[.!?…]["'”’»]*$/;

/**
 * Whether these last words of a note end a sentence inside a bracket, as "(See the map.)" does. An
 * abbreviation there, as in "(3rd ed.)", ends none, nor does the "(n.d.)" of a source.
 */
function endInBracket(words: string): boolean {
  const end = /[.!?…]["'”’»]*[)\]]["'”’»)\]]*$/.exec(words);
  if (!end) return false;
  const before = words.slice(0, end.index);
  const opened = Math.max(before.lastIndexOf("("), before.lastIndexOf("["));
  return opened < 0 || /^["'“‘]*\p{Lu}/u.test(before.slice(opened + 1));
}

/**
 * The quotation marks that a text ends in. ’ and ' close only what was opened: they are apostrophes
 * too. Straight ones are in words only, as those of a source were made curly.
 */
function closingQuotes(text: string, isWords = false): string {
  const [quotes = ""] = /["'”’]+$/.exec(text) ?? [""];
  const before = text.slice(0, text.length - quotes.length);
  const allowed = [
    "”",
    ...(before.includes("‘") ? ["’"] : []),
    ...(isWords && before.includes('"') ? ['"'] : []),
    ...(isWords && /(?:^|[\s([“"])'/.test(before) ? ["'"] : []),
  ];
  let from = quotes.length;
  while (from > 0 && allowed.includes(quotes.charAt(from - 1))) from -= 1;
  return quotes.slice(from);
}

/** With a full stop or a comma after it, which goes inside closing quotation marks. */
function closedWith(mark: string, runs: Run[], isWords = false): Run[] {
  const result = joined(runs);
  const last = result.at(-1);
  const quotes = closingQuotes(plain(result), isWords);
  if (last && quotes !== "" && last.text.length >= quotes.length) {
    last.text = `${last.text.slice(0, last.text.length - quotes.length)}${mark}${quotes}`;
    return result;
  }
  return joined([...result, { text: mark }]);
}

function withoutLastSpace(runs: Run[]): Run[] {
  const result = joined(runs);
  for (let last = result.at(-1); last; last = result.at(-1)) {
    last.text = last.text.trimEnd();
    if (last.text !== "") break;
    result.pop();
  }
  return result;
}

/** The runs with a full stop at the end, unless they end a sentence already. */
function ended(runs: Run[], lastWords = ""): Run[] {
  const result = withoutLastSpace(runs);
  const text = plain(result);
  if (text === "" || SENTENCE_END.test(text) || endInBracket(lastWords.trimEnd())) return result;
  return closedWith(".", result, lastWords !== "");
}

const NO_SPACE_BEFORE = /^(?:[\s,.;:!?)\]’”—–]|'(?:s|d|m|ll|re|ve|t)?(?![\p{L}\p{N}]))/iu;
const NO_SPACE_AFTER = /(?:[\s([“‘—–]|(?:^|[\s([“‘—–])["']+)$/;

function needsSpace(before: string, after: string, isQuoteOpen: boolean): boolean {
  if (NO_SPACE_BEFORE.test(after) || NO_SPACE_AFTER.test(before)) return false;
  return !(after.startsWith('"') && isQuoteOpen);
}

/** Puts words after a source. */
function withWords(before: Run[], words: Run[], isQuoteOpen: boolean): Run[] {
  const text = plain(words);
  if (/^\s*\p{Lu}/u.test(text)) return spaced(ended(before), words, isQuoteOpen); // a new sentence
  const mark = /^(?:,|\.(?!\.))/.exec(text)?.[0];
  if (mark === undefined) return spaced(before, words, isQuoteOpen);
  const [first, ...rest] = joined(words);
  const after = first ? [{ ...first, text: first.text.slice(1) }, ...rest] : [];
  // A source that ends in "Rivers?" or "ed." needs no second full stop.
  if (mark === "." && SENTENCE_END.test(plain(before))) return [...before, ...after];
  // Outside of quotation marks it stays with the words, and looks as they do.
  if (closingQuotes(plain(before)) === "") return [...before, ...words];
  return [...closedWith(mark, before), ...after];
}

function spaced(before: Run[], after: Run[], isQuoteOpen = false): Run[] {
  if (before.length === 0 || after.length === 0) return [...before, ...after];
  const space = needsSpace(plain(before), plain(after), isQuoteOpen);
  return [...before, ...(space ? [{ text: " " }] : []), ...after];
}

function missingRuns({ prefix, locator, suffix }: SourcePart): Run[] {
  const where = locator && locator.value.trim() !== "" ? `, ${locatorWords(locator)}` : "";
  let runs: Run[] = [{ text: `[source missing]${where}` }];
  if (prefix.trim() !== "") runs = spaced([{ text: prefix }], runs);
  return suffix.trim() === "" ? runs : spaced(runs, [{ text: suffix }]);
}

const ABBREVIATION = /(?:^|[\s(])(?:cf|e\.g|i\.e|esp|viz|vs|ed|eds|trans|pp?|vols?|nos?)\.\s*$/i;

function beginsSentence(before: string): boolean {
  return before === "" || (/[.!?…][)\]”’"']*\s*$/.test(before) && !ABBREVIATION.test(before));
}

/** `cited` has what citeproc wrote for each citation. */
export function finished(plan: PlannedNote, cited: Map<number, string>): FormattedNote {
  const missing: number[] = [];
  let runs: Run[] = [];
  // All words so far, to know whether a straight quotation mark opens or closes.
  let allWords = "";
  let last: Piece | undefined;
  for (const piece of plan.pieces) {
    if ("words" in piece) {
      const isQuoteOpen = allWords.split('"').length % 2 === 0;
      runs = last ? withWords(runs, piece.words, isQuoteOpen) : piece.words;
      allWords += plain(piece.words);
    } else {
      let next: Run[];
      if ("missing" in piece) {
        if (!missing.includes(piece.missing.source_id)) missing.push(piece.missing.source_id);
        next = missingRuns(piece.missing);
      } else {
        const begins = beginsSentence(plain(runs));
        next = citedRuns(cited.get(piece.citation) ?? "", piece.genres, begins);
      }
      const follows = last && !("words" in last);
      runs = follows ? [...runs, { text: "; " }, ...next] : spaced(runs, next);
    }
    last = piece;
  }
  if (plan.pieces.every((piece) => "words" in piece)) {
    return { id: plan.id, runs: joined(runs), missing };
  }
  const lastWords = last && "words" in last ? plain(last.words) : "";
  return { id: plan.id, runs: ended(runs, lastWords), missing };
}
