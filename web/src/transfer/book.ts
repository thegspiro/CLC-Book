/**
 * What was found, together with what was decided: which source each footnote means by now, and
 * what is left to look at. The rules are those of server/clcbook/transfer/{answers,bring_in}.py.
 */

import type { Footnote } from "../../../citations/src/types.ts";
import { nameFields, type Content, type Source } from "../sources/types";
import { titleOf } from "../sources/words";
import { titled } from "../writing/tree";
import type { Answers } from "./answering";
import type {
  Answer,
  Found,
  Group,
  Locator,
  Note,
  NoteValue,
  Piece,
  Sign,
  Work,
  WorkValue,
} from "./types";

/** The works have no number of their own yet. No source in the library has one so high. */
const FIRST_ID = 1_000_000_000;

/** The most that may stand after a source in a footnote, as the server counts it. */
export const AFTER_LENGTH = 500;

export interface SeenWork {
  key: string;
  work: Work;
  answer: WorkValue | null;
  /** The one that counts: itself, or another one that it is the same as. */
  main: string;
  /** As it is by now. */
  content: Content;
  /** For the formatter. */
  id: number;
  isInLibrary: boolean;
  isSkipped: boolean;
  /** Its fields hold a guess that nobody has looked at. */
  isLeft: boolean;
  /** The footnotes that mean it, if this is the one that counts. */
  notes: SeenNote[];
}

export interface SeenNote {
  id: string;
  note: Note;
  piece: Piece;
  group: Group;
  answer: NoteValue | null;
  /** Which source it means, as it was answered or else as it was found. */
  work: SeenWork | null;
  locator: Locator | null;
  /** The words that would go if this were confirmed as it was found. */
  left_over: string;
}

export interface SeenSign {
  id: string;
  sign: Sign;
  piece: Piece;
  /** Null as long as nobody has looked at it. It is kept then too. */
  keep: boolean | null;
}

export interface Book {
  found: Found;
  answers: Answers;
  pieces: { piece: Piece; title: string; isLeft: boolean }[];
  /** Those with a guess in them come first, in the order of the file. */
  works: SeenWork[];
  notes: SeenNote[];
  signs: SeenSign[];
}

const valueOf = <K extends Answer["kind"]>(answers: Answers, kind: K, item: string) =>
  (answers.get(`${kind} ${item}`) ?? null) as Extract<Answer, { kind: K }>["value"];

/** The work, the one that it is the same as, and so on. The last is the one that counts. */
export function chain(answers: Answers, key: string): string[] {
  const keys = [key];
  for (;;) {
    const answer = valueOf(answers, "work", keys.at(-1) ?? key);
    if (answer === null || !("same_as" in answer) || keys.includes(answer.same_as)) return keys;
    keys.push(answer.same_as);
  }
}

export function bookOf(found: Found, answers: Answers, library: readonly Source[] | null): Book {
  const known = new Map(library?.map((one) => [one.id, one]));
  const works = new Map(
    found.works.map((work, index): [string, SeenWork] => {
      const { key } = work;
      const answer = valueOf(answers, "work", key);
      let source_id = answer !== null && "fields" in answer ? null : work.source_id;
      if (answer !== null && "source_id" in answer) ({ source_id } = answer);
      const source = source_id === null ? undefined : known.get(source_id);
      const { kind, fields } = answer !== null && "fields" in answer ? answer : (source ?? work);
      return [
        key,
        {
          ...{ key, work, answer },
          main: chain(answers, key).at(-1) ?? key,
          content: { kind, fields, note: "", always_listed: false },
          id: source?.id ?? FIRST_ID + index,
          isInLibrary: source_id !== null,
          isSkipped: answer !== null && "skip" in answer,
          isLeft: answer === null && !work.sure && work.source_id === null,
          notes: [],
        },
      ];
    }),
  );
  const mainOf = (key: string | null) => works.get(works.get(key ?? "")?.main ?? "") ?? null;
  const notes = found.notes.flatMap((note): SeenNote[] => {
    const { proposal } = note;
    const piece = found.pieces[note.piece];
    if (proposal === null || piece === undefined) return [];
    const answer = valueOf(answers, "note", note.id);
    const isSource = answer?.as === "source";
    const seen: SeenNote = {
      ...{ id: note.id, note, piece, answer, group: proposal.group },
      work: mainOf(isSource ? answer.work : proposal.work),
      locator: isSource ? answer.locator : proposal.locator,
      left_over: proposal.left_over,
    };
    if (answer?.as !== "words") seen.work?.notes.push(seen);
    return [seen];
  });
  const isFirst = ({ work }: SeenWork) => !work.sure && work.source_id === null;
  const all = [...works.values()];
  // In the bibliography, as nothing cites it, even where Chicago would leave it out.
  for (const one of all)
    if (one.work.origin === "bibliography" && one.notes.length === 0)
      one.content = { ...one.content, always_listed: true };
  return {
    ...{ found, answers, notes },
    pieces: found.pieces.map((piece) => {
      const title = valueOf(answers, "title", `${piece.index}`)?.title ?? piece.title;
      return { piece, title, isLeft: title === "" };
    }),
    works: [...all.filter(isFirst), ...all.filter((one) => !isFirst(one))],
    signs: found.signs.flatMap((sign) => {
      const piece = found.pieces[sign.piece];
      const keep = valueOf(answers, "sign", sign.mark_id)?.keep ?? null;
      return piece === undefined ? [] : [{ id: sign.mark_id, sign, piece, keep }];
    }),
  };
}

export const nameOfPiece = (book: Book, index: number) => titled(book.pieces[index]?.title ?? "");
export const nameOfWork = ({ content }: SeenWork) => titleOf(content);

/** What a footnote was found to be, for as long as its source is one that is added. */
export const canConfirm = ({ work, group }: SeenNote) =>
  work !== null && !work.isSkipped && (group === "matched" || group === "probable");

/** Puts words after a source, as a sentence of their own if they look like one. */
export function afterSource(words: string): string {
  const own = words.trim();
  return /^\p{Lu}/u.test(own) ? `. ${own}` : own;
}

/** One letter apart, or two that stand in the wrong order. As in server/clcbook/transfer/matching.py. */
function isNearly(one: string, other: string): boolean {
  if (Math.abs(one.length - other.length) > 1) return false;
  let start = 0;
  while (start < Math.min(one.length, other.length) && one[start] === other[start]) start += 1;
  const [a, b] = [one.slice(start), other.slice(start)];
  if (a.slice(1) === b.slice(1) || a.slice(1) === b || a === b.slice(1)) return true;
  return a[0] === b[1] && a[1] === b[0] && a.slice(2) === b.slice(2);
}

/**
 * How the source spells a name, if the words that would go are only that name with a slip. It
 * prints all the same, so they are of no use after the source.
 */
export function spelledAs(words: string, { content }: SeenWork): string | null {
  const own = words.replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, "").toLowerCase();
  if (own.length < 4) return null;
  const names = nameFields.flatMap((field) => content.fields[field] ?? []);
  const parts = names.flatMap(({ family, given }) => [family ?? "", given ?? ""]);
  return parts.find((name) => name !== "" && isNearly(own, name.toLowerCase())) ?? null;
}

export const isAfterTooLong = (words: string) => Array.from(words).length > AFTER_LENGTH;

/** The answer that takes a footnote as it was found. */
export function confirming(seen: SeenNote, suffix = ""): Answer {
  const { id, group, work, locator } = seen;
  if (group === "own_words" || work === null) return keepingWords(id);
  return { kind: "note", item: id, value: { as: "source", work: work.key, locator, suffix } };
}
export const keepingWords = (id: string): Answer => ({
  kind: "note",
  item: id,
  value: { as: "words" },
});

/** The answers that put back what there was before these. */
export function undoing(answers: Answers, given: readonly Answer[]): Answer[] {
  return given
    .map(
      ({ kind, item }) => ({ kind, item, value: answers.get(`${kind} ${item}`) ?? null }) as Answer,
    )
    .reverse();
}

/** So that a footnote can be shown as it will print, which depends on those before it. */
export function chapterPlan(book: Book, piece: number, suffixes: ReadonlyMap<string, string>) {
  const cited = new Map<number, Source>();
  const notes = book.notes
    .filter((seen) => seen.note.piece === piece)
    .map((seen): Footnote => {
      const { id, answer, work, locator, note } = seen;
      const isSource = answer === null ? canConfirm(seen) : answer.as === "source";
      if (!isSource || work === null)
        return { id, unsure: false, parts: [{ type: "words", content: note.content }] };
      cited.set(work.id, {
        ...{ ...work.content, id: work.id, revision: 1, updated_at: "", removed: false },
      });
      const suffix = answer?.as === "source" ? answer.suffix : (suffixes.get(id) ?? "");
      const part = { type: "source" as const, source_id: work.id, locator, prefix: "", suffix };
      return { id, unsure: false, parts: [part] };
    });
  return { notes, sources: [...cited.values()] };
}

/** What an answer is about, in the middle of a sentence. */
export function aboutAnswer(book: Book, { kind, item, value }: Answer): string {
  if (kind === "title") return `the title of “${nameOfPiece(book, Number(item))}”`;
  if (kind === "work") {
    const work = book.works.find(({ key }) => key === item);
    const name = work === undefined ? "a source" : `the source “${nameOfWork(work)}”`;
    // As when that was done in another window meanwhile.
    return value !== null && "skip" in value
      ? `${name}, which cannot be left out while a footnote is confirmed for it`
      : name;
  }
  if (kind === "note") {
    const seen = book.notes.find(({ id }) => id === item);
    return seen === undefined
      ? "a footnote"
      : `footnote ${seen.note.number} in “${nameOfPiece(book, seen.note.piece)}”`;
  }
  const sign = book.signs.find(({ id }) => id === item);
  return sign === undefined
    ? "a place marked ##"
    : `a place marked ## in “${nameOfPiece(book, sign.piece.index)}”`;
}

/** How much is left to look at. None of it has to be. */
export function leftIn(book: Book) {
  return {
    chapters: book.pieces.filter(({ isLeft }) => isLeft).length,
    sources: book.works.filter(({ isLeft }) => isLeft).length,
    footnotes: book.notes.filter(({ answer }) => answer === null).length,
    places: book.signs.filter(({ keep }) => keep === null).length,
  };
}
