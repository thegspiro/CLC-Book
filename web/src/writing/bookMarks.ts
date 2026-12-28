/**
 * The private marks of the whole book. The open text has its own, as they are now. The outline
 * says only how many places to come back to there are, so the texts of the other pieces are read
 * for the rest, each once for as long as nobody writes in it.
 */

import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { privateKinds, type PrivateKind } from "./kinds";
import { marksOf, type MarkPlace } from "./marking";
import { schema } from "./schema";
import { everyPiece, findHeading, numbered, titled } from "./tree";
import type { OutlineData, Piece, PieceText } from "./types";

export interface BookPlace extends MarkPlace {
  piece_id: number;
  /** The section it is in, or the piece. */
  title: string;
  /** The piece, if the title is that of a section in one that is not open. */
  where: string | null;
}

interface Read {
  /** At least as new as this one of the outline. */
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

/** So that the texts do not all come at once. */
const AT_ONCE = 3;

async function readAll(pieces: Piece[], into: Map<number, Read>): Promise<boolean> {
  const queue = [...pieces];
  let isGood = true;
  const work = async () => {
    for (let piece = queue.shift(); piece !== undefined; piece = queue.shift())
      try {
        const { text } = await api.get<PieceText>(`/pieces/${piece.id}`);
        into.set(piece.id, {
          ...{ revision: piece.revision, marks: marksOf(schema.nodeFromJSON(text)) },
        });
      } catch {
        isGood = false;
      }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  return isGood;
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
    const asked = new Set(wanted.split(" ").map((one) => Number(one.split(":")[0])));
    void readAll(
      listed.filter((piece) => asked.has(piece.id)),
      knownOf(userKey),
    ).then((isGood) => {
      if (isGone) return;
      setFailed(!isGood);
      setRound((now) => now + 1);
    });
    return () => {
      isGone = true;
    };
    // What failed is not asked for without end, but only by `again`.
  }, [wanted, userKey]);

  const places: BookPlace[] = [];
  let toCome = 0;
  for (const piece of listed) {
    const isOpen = piece.id === id;
    const marks = (isOpen ? live : null) ?? pieces.get(piece.id)?.marks;
    if (marks === undefined) toCome += piece.come_back;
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
  const isComplete = missing.length === 0;
  const counts = Object.fromEntries(
    privateKinds.map((kind) => [kind, places.filter((one) => one.kind === kind).length]),
  ) as Record<PrivateKind, number>;
  counts.comeBack += toCome;
  return {
    places,
    counts,
    /** Whether something is still missing, and whether it is on its way. */
    state: isComplete ? ("done" as const) : failed ? ("failed" as const) : ("reading" as const),
    again: () => {
      setFailed(false);
      void readAll(missing, pieces).then((isGood) => {
        setFailed(!isGood);
        setRound((now) => now + 1);
      });
    },
  };
}

export type BookMarks = ReturnType<typeof useBookMarks>;
