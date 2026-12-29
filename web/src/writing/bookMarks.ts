/**
 * The private marks of the whole book. The open text has its own, as they are now. The server is
 * asked for all others at once, and again when the outline tells of a text that is newer.
 */

import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { privateKinds, type PrivateKind } from "./kinds";
import type { MarkPlace } from "./marking";
import { everyPiece, findHeading, numbered, titled } from "./tree";
import type { OutlineData, Piece } from "./types";

export interface BookPlace extends MarkPlace {
  piece_id: number;
  /** The section it is in, or the piece. */
  title: string;
  /** The piece, if the title is that of a section in one that is not open. */
  where: string | null;
}

interface Read {
  revision: number;
  marks: MarkPlace[];
}

/** Of one person at a time, or the next one here would find the notes of the one before. */
let known: { userKey: string; pieces: Map<number, Read> } = { userKey: "", pieces: new Map() };
const knownOf = (userKey: string) => {
  if (known.userKey !== userKey) known = { userKey, pieces: new Map() };
  return known.pieces;
};
export const forgetMarks = () => {
  known = { userKey: "", pieces: new Map() };
};

/** What the server says of them. False if it did not answer. */
async function readAll(into: Map<number, Read>): Promise<boolean> {
  try {
    const { pieces } = await api.get<{ pieces: (Read & { id: number })[] }>("/outline/marks");
    // An older answer may come later.
    for (const { id, revision, marks } of pieces)
      if ((into.get(id)?.revision ?? 0) <= revision) into.set(id, { revision, marks });
    return true;
  } catch {
    return false;
  }
}

/** Of a text that has changed since, not the kinds that the outline says are not in it any more. */
function marksNow(read: Read | undefined, piece: Piece): MarkPlace[] | undefined {
  if (read === undefined || read.revision >= piece.revision) return read?.marks;
  return read.marks.filter(({ kind }) =>
    kind === "comeBack" ? piece.come_back > 0 : piece.words > 0,
  );
}

interface Asked {
  userKey: string;
  /** As the server has it. */
  outline: OutlineData | null;
  /** The piece that is open, and its marks. */
  id: number;
  live: MarkPlace[] | null;
  /** Every kind, and not only what to come back to. */
  all: boolean;
  /** Whether anyone looks at them. */
  on: boolean;
}

export function useBookMarks({ userKey, outline, id, live, all, on }: Asked) {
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
  const missing = listed.filter(
    (piece) =>
      piece.id !== id &&
      (all ? piece.words > 0 || piece.come_back > 0 : piece.come_back > 0) &&
      (pieces.get(piece.id)?.revision ?? 0) < piece.revision,
  );
  const wanted = on ? missing.map(({ id, revision }) => `${id}:${revision}`).join(" ") : "";
  useEffect(() => {
    if (wanted === "") return;
    let isGone = false;
    void readAll(knownOf(userKey)).then((isGood) => {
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

  const isAnswered = missing.length === 0 || (on && answered === wanted);
  const places: BookPlace[] = [];
  let toCome = 0;
  for (const piece of listed) {
    const isOpen = piece.id === id;
    const marks = (isOpen ? live : null) ?? marksNow(pieces.get(piece.id), piece);
    if (marks === undefined && !isAnswered) toCome += piece.come_back;
    for (const mark of marks ?? []) {
      const heading =
        mark.heading_id === null || outline === null
          ? undefined
          : findHeading(outline, { piece_id: piece.id, heading_id: mark.heading_id });
      places.push({
        ...{ ...mark, piece_id: piece.id },
        title: heading === undefined ? numbered(piece) : titled(heading.title),
        where: heading === undefined || isOpen ? null : `In ${numbered(piece)}`,
      });
    }
  }
  const counts = Object.fromEntries(
    privateKinds.map((kind) => [kind, places.filter((one) => one.kind === kind).length]),
  ) as Record<PrivateKind, number>;
  counts.comeBack += toCome;
  return {
    places,
    counts,
    /** Whether something is still missing, and whether it is on its way. */
    state: isAnswered ? ("done" as const) : failed ? ("failed" as const) : ("reading" as const),
    again: () => {
      setFailed(false);
      void readAll(pieces).then((isGood) => {
        if (isGood) setAnswered(wanted);
        setFailed(!isGood);
        setRound((now) => now + 1);
      });
    },
  };
}

export type BookMarks = ReturnType<typeof useBookMarks>;
