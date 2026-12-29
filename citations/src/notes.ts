// The parts of a footnote put together as one text. citeproc writes only the citations in it.
import type { Citation, CitationItem } from "citeproc";
import type { Item } from "./item.ts";
import { fromTagged, guarded, joined, plain } from "./runs.ts";
import type { Footnote, FormattedNote, LocatorType, Run, SourcePart, WordsPart } from "./types.ts";

const LABELS: Record<LocatorType, string> = {
  page: "page",
  time: "timestamp",
  chapter: "chapter",
  section: "section",
  number: "number",
  volume: "volume",
};

type Piece =
  | { words: Run[] }
  | { citation: number; first: Item } // sources that follow each other, by the number of their citation
  | { missing: number };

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

function citationItem(part: SourcePart, id: string): CitationItem {
  const item: CitationItem = { id };
  const locator = part.locator?.value.trim();
  if (part.locator && locator) {
    item.locator = guarded(locator);
    item.label = LABELS[part.locator.type];
  }
  if (part.prefix.trim() !== "") item.prefix = guarded(part.prefix);
  if (part.suffix.trim() !== "") item.suffix = guarded(part.suffix);
  return item;
}

/** At the start of a note: "Letter to Ann Doe", which the style writes small in a short form. */
export function started(runs: Run[], item: Item): Run[] {
  const [first, ...rest] = runs;
  if (!first || typeof item.genre !== "string" || !first.text.startsWith(item.genre)) return runs;
  return [{ ...first, text: first.text.charAt(0).toUpperCase() + first.text.slice(1) }, ...rest];
}

/** What to ask of citeproc for these notes, and where its answers go. */
export function planned(
  notes: Footnote[],
  itemOf: (source: number) => Item | undefined,
): { plans: PlannedNote[]; citations: Citation[] } {
  const citations: Citation[] = [];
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
        pieces.push({ missing: part.source_id });
      } else if (last && "citation" in last) {
        citations[last.citation]?.citationItems.push(citationItem(part, item.id));
      } else {
        pieces.push({ citation: citations.length, first: item });
        citations.push({
          citationID: `c${citations.length}`,
          citationItems: [citationItem(part, item.id)],
          properties: { noteIndex: at + 1 },
        });
      }
    }
    return { id: note.id, pieces };
  });
  return { plans, citations };
}

const ENDED = /[.!?…][)\]”’"'»]*$/;

/** The runs with a full stop at the end, unless they have an end already. */
export function ended(runs: Run[]): Run[] {
  const result = joined(runs);
  let last = result.at(-1);
  while (last) {
    last.text = last.text.trimEnd();
    if (last.text !== "") break;
    result.pop();
    last = result.at(-1);
  }
  const text = plain(result);
  if (!last || ENDED.test(text)) return result;
  // The full stop goes inside closing quotation marks. ’ closes one only if ‘ opened it: it is
  // an apostrophe too.
  const quotes = (text.includes("‘") ? /[”’]+$/ : /”+$/).exec(last.text)?.[0] ?? "";
  if (quotes !== "") {
    last.text = `${last.text.slice(0, -quotes.length)}.${quotes}`;
    return result;
  }
  return joined([...result, { text: "." }]);
}

const NO_SPACE_BEFORE = /^[\s,.;:!?)\]’”—–]/u;
const NO_SPACE_AFTER = /[\s([“‘—–]$/u;

function join(before: Run[], after: Run[], afterWords: boolean): Run[] {
  if (before.length === 0) return after;
  const next = plain(after);
  let start = before;
  if (!afterWords && /^\s*\p{Lu}/u.test(next)) start = ended(before); // a new sentence
  const close = NO_SPACE_BEFORE.test(next) || NO_SPACE_AFTER.test(plain(start));
  return [...start, ...(close ? [] : [{ text: " " }]), ...after];
}

/** `cited` has what citeproc wrote for each citation. */
export function finished(plan: PlannedNote, cited: Map<number, string>): FormattedNote {
  const missing: number[] = [];
  let runs: Run[] = [];
  let last: Piece | undefined;
  for (const piece of plan.pieces) {
    let next: Run[];
    if ("words" in piece) {
      next = piece.words;
    } else if ("missing" in piece) {
      if (!missing.includes(piece.missing)) missing.push(piece.missing);
      next = [{ text: "[source missing]" }];
    } else {
      next = fromTagged(cited.get(piece.citation) ?? "");
      if (last === undefined) next = started(next, piece.first);
    }
    if (last && !("words" in last) && !("words" in piece)) {
      runs = [...runs, { text: "; " }, ...next];
    } else {
      runs = join(runs, next, last !== undefined && "words" in last);
    }
    last = piece;
  }
  const cites = plan.pieces.some((piece) => !("words" in piece));
  return { id: plan.id, runs: cites ? ended(runs) : joined(runs), missing };
}
