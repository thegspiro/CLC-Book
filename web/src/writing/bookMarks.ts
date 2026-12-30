/**
 * The private marks of the whole book, and the claims that need a source. The open text has its
 * own, as they are now. The server is asked for all others at once, and again when the outline
 * tells of a text that is newer.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import type { PieceNotes } from "../sources/types";
import { privateKinds, type PrivateKind } from "./kinds";
import type { MarkPlace } from "./marking";
import { claimAt } from "./notes/claim";
import { allNotes } from "./notes/numbers";
import { schema } from "./schema";
import { everyPiece, findHeading, numbered, titled } from "./tree";
import type { Doc, OutlineData, Piece } from "./types";
import { useDesks } from "./useDesks";

/** A claim that needs a source is no private mark, but it is counted and listed with them. */
export type BookKind = PrivateKind | "needed";
const bookKinds: readonly BookKind[] = [...privateKinds, "needed"];

interface Found {
  id: string;
  kind: BookKind;
  note: string;
  excerpt: string;
  heading_id: string | null;
}

export interface BookPlace extends Found {
  piece_id: number;
  /** The section it is in, or the piece. */
  title: string;
  /** The piece, if the title is that of a section in one that is not open. */
  where: string | null;
}

interface Read<T> {
  revision: number;
  all: T[];
}
/** The suggested changes of the others stand in the text itself, and here is only how many. */
interface ReadMarks extends Read<MarkPlace> {
  suggestions: number;
}
/** A chapter that has suggested changes. */
export interface SuggestedIn {
  piece_id: number;
  title: string;
  count: number;
}
interface Known {
  marks: Map<number, ReadMarks>;
  claims: Map<number, Read<Found>>;
}

const nothing = (): Known => ({ marks: new Map(), claims: new Map() });
/** Of one person at a time, or the next one here would find the notes of the one before. */
let known = { userKey: "", pieces: nothing() };
const knownOf = (userKey: string) => {
  if (known.userKey !== userKey) known = { userKey, pieces: nothing() };
  return known.pieces;
};

/** What the server says of them. False if it did not answer. */
async function readInto<R extends { revision: number }>(
  into: Map<number, R>,
  answer: Promise<{ id: number; read: R }[]>,
): Promise<boolean> {
  try {
    // An older answer may come later.
    for (const { id, read } of await answer)
      if ((into.get(id)?.revision ?? 0) <= read.revision) into.set(id, read);
    return true;
  } catch {
    return false;
  }
}

interface MarksOfPiece {
  id: number;
  revision: number;
  marks: MarkPlace[];
  /** A server from before them does not say it. */
  suggestions?: number;
}
const readMarks = async () => {
  const { pieces } = await api.get<{ pieces: MarksOfPiece[] }>("/outline/marks");
  return pieces.map(({ id, revision, marks, suggestions = 0 }) => ({
    ...{ id, read: { revision, all: marks, suggestions } },
  }));
};
const readClaims = async () => {
  const { pieces } = await api.get<{ pieces: PieceNotes[] }>("/notes");
  return pieces.map(({ id, revision, needed }) => ({
    id,
    read: { revision, all: needed.map((one): Found => ({ ...one, kind: "needed" })) },
  }));
};

/** What there is of one is kept, also if the other could not be read. */
async function readAll({ marks, claims }: Known, asks: { marks: boolean; claims: boolean }) {
  const answers = await Promise.all([
    !asks.marks || readInto(marks, readMarks()),
    !asks.claims || readInto(claims, readClaims()),
  ]);
  return answers.every((isGood) => isGood);
}

/** Of a text that has changed since, not what the outline says is not in it any more. */
function marksNow(read: Read<MarkPlace> | undefined, piece: Piece): MarkPlace[] | undefined {
  if (read === undefined || read.revision >= piece.revision) return read?.all;
  return read.all.filter(({ kind }) => kind !== "comeBack" || piece.come_back > 0);
}

/** The same as the server reads out of a text that is saved. */
function claimsIn(text: Doc): Found[] {
  const doc = schema.nodeFromJSON(text);
  let heading_id: string | null = null;
  const headings: { pos: number; id: string }[] = [];
  doc.forEach((block, pos) => {
    if (block.type.name === "heading") headings.push({ pos, id: block.attrs.id as string });
  });
  return allNotes(doc)
    .filter(({ node }) => node.type.name === "sourceNeeded")
    .map(({ node, pos }) => {
      while (headings[0] !== undefined && headings[0].pos < pos)
        heading_id = headings.shift()?.id ?? null;
      const { id, note } = node.attrs as { id: string; note: string };
      return { ...{ id, note, heading_id, kind: "needed" }, excerpt: claimAt(doc, pos) };
    });
}

interface Asked {
  userKey: string;
  /** As the server has it. */
  outline: OutlineData | null;
  /** The piece that is open, and its marks. */
  id: number;
  live: MarkPlace[] | null;
  /** How many suggested changes are in it. */
  suggested?: number | null;
  /** Every kind and the claims, and not only what to come back to. */
  all: boolean;
  /** Whether anyone looks at them. */
  on: boolean;
}

export function useBookMarks(asked: Asked) {
  const { userKey, outline, id, live, suggested: suggestedHere = null, all, on } = asked;
  const pieces = knownOf(userKey);
  const [, setRound] = useState(0);
  const [failed, setFailed] = useState(false);
  /** What was asked for last and answered. What is not in the answer is no longer in the book. */
  const [answered, setAnswered] = useState("");
  // What is set aside is out of the book, and is not listed with the chapters either.
  const listed = useMemo(
    () =>
      outline === null
        ? []
        : everyPiece(outline)
            .filter(({ entry, shelf }) => shelf !== "aside" || entry.id === id)
            .map(({ entry }) => entry),
    [outline, id],
  );
  const desks = useDesks();
  // The desk has the text that is open here. `live` is another one whenever that has changed.
  const own = useMemo(() => {
    const desk = all && on ? desks.here(id) : undefined;
    return desk === undefined ? null : claimsIn(desk.read());
  }, [desks, id, live, all, on]);
  const isNewer = (map: Map<number, Read<unknown>>, { id, revision }: Piece) =>
    (map.get(id)?.revision ?? 0) < revision;
  const missing = {
    marks: listed.filter(
      (piece) =>
        piece.id !== id &&
        // Of the other kinds the outline tells nothing, and a mark can be on what is not a word.
        (all || piece.come_back > 0) &&
        isNewer(pieces.marks, piece),
    ),
    claims: listed.filter(
      (piece) =>
        all &&
        // A text that is only read here has no desk.
        (piece.id !== id || (live !== null && own === null)) &&
        isNewer(pieces.claims, piece),
    ),
  };
  const asks = { marks: missing.marks.length > 0, claims: missing.claims.length > 0 };
  const isMissing = asks.marks || asks.claims;
  const named = (all: Piece[]) => all.map(({ id, revision }) => `${id}:${revision}`).join(" ");
  const wanted = on && isMissing ? `${named(missing.marks)}/${named(missing.claims)}` : "";
  const ask = useRef(() => readAll(pieces, asks));
  useEffect(() => {
    ask.current = () => readAll(pieces, asks);
  });
  useEffect(() => {
    if (wanted === "") return;
    let isGone = false;
    void ask.current().then((isGood) => {
      if (isGone) return;
      if (isGood) setAnswered(wanted);
      setFailed(!isGood);
      setRound((now) => now + 1);
    });
    return () => {
      isGone = true;
    };
    // What failed is not asked for without end, but only by `again`.
  }, [wanted, userKey]);

  const isAnswered = !isMissing || (on && answered === wanted);
  const places: BookPlace[] = [];
  let toCome = 0;
  for (const piece of listed) {
    const isOpen = piece.id === id;
    const marks = (isOpen ? live : null) ?? marksNow(pieces.marks.get(piece.id), piece);
    if (marks === undefined && !isAnswered) toCome += piece.come_back;
    const claims = (isOpen ? own : null) ?? pieces.claims.get(piece.id)?.all;
    for (const mark of [...(marks ?? []), ...((all && claims) || [])]) {
      const heading =
        mark.heading_id === null || outline === null
          ? undefined
          : findHeading(outline, { piece_id: piece.id, heading_id: mark.heading_id });
      places.push({
        ...{ id: mark.id, kind: mark.kind, note: mark.note, excerpt: mark.excerpt },
        ...{ heading_id: mark.heading_id, piece_id: piece.id },
        title: heading === undefined ? numbered(piece) : titled(heading.title),
        where: heading === undefined || isOpen ? null : `In ${numbered(piece)}`,
      });
    }
  }
  const counts = Object.fromEntries(
    bookKinds.map((kind) => [kind, places.filter((one) => one.kind === kind).length]),
  ) as Record<BookKind, number>;
  counts.comeBack += toCome;
  const suggestedIn = (piece: Piece): SuggestedIn => ({
    ...{ piece_id: piece.id, title: numbered(piece) },
    count: (piece.id === id ? suggestedHere : null) ?? pieces.marks.get(piece.id)?.suggestions ?? 0,
  });
  const at = listed.findIndex((piece) => piece.id === id);
  const others = [...listed.slice(at + 1), ...listed.slice(0, Math.max(0, at))];
  return {
    places,
    counts,
    /** The chapters that have suggested changes, and the next of them after the one that is open. */
    suggested: listed.map(suggestedIn).filter(({ count }) => count > 0),
    nextSuggested: others.map(suggestedIn).find(({ count }) => count > 0) ?? null,
    /** Whether something is still missing, and whether it is on its way. */
    state: isAnswered ? ("done" as const) : failed ? ("failed" as const) : ("reading" as const),
    again: () => {
      setFailed(false);
      void readAll(pieces, asks).then((isGood) => {
        if (isGood) setAnswered(wanted);
        setFailed(!isGood);
        setRound((now) => now + 1);
      });
    },
  };
}

export type BookMarks = ReturnType<typeof useBookMarks>;
