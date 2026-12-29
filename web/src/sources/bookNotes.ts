/** What the texts of the book cite, and where they still need a source, as the server reads it. */

import { useEffect, useRef, useState } from "react";
import { codeOf, isEnded, useSession } from "../session";
import { useOutline } from "../writing/outline";
import { everyPiece, findHeading, numbered, titled } from "../writing/tree";
import type { OutlineData } from "../writing/types";
import { useNews } from "../writing/useDesks";
import { useSources } from "./SourcesProvider";
import type { PieceNotes } from "./types";

/**
 * Asked for when a screen opens and whenever the person is back at it, as the texts change on
 * other screens. Only for those who may work in a chapter: the server refuses all others.
 */
export function useBookNotes() {
  const { notes, notesError, readNotes } = useSources();
  const { outline, reload } = useOutline();
  const { state, ended } = useSession();
  const { waiting } = useNews();
  const [round, setRound] = useState(0);
  const [isVisible, setVisible] = useState(() => document.visibilityState !== "hidden");
  useEffect(() => {
    const look = () => {
      setVisible(document.visibilityState !== "hidden");
      if (document.visibilityState !== "hidden") setRound((before) => before + 1);
    };
    document.addEventListener("visibilitychange", look);
    return () => {
      document.removeEventListener("visibilitychange", look);
    };
  }, []);
  const read = () => {
    readNotes().catch((cause: unknown) => {
      const code = codeOf(cause);
      if (isEnded(code)) ended(code);
    });
  };
  const latest = useRef({ read, reload });
  useEffect(() => {
    latest.current = { read, reload };
  });
  const isHere = isVisible && state.status === "in" && state.expired === undefined;
  // What waited to be saved may be in the book now.
  const now = `${round} ${waiting.map(({ piece }) => piece).join()}`;
  const isFirst = useRef(true);
  useEffect(() => {
    if (!isHere) return;
    latest.current.read();
    // The names of the chapters come from the outline, which is read when the screen opens.
    if (!isFirst.current) void latest.current.reload();
    isFirst.current = false;
  }, [isHere, now]);
  return { notes, error: notesError, outline, again: read };
}

export interface Claim {
  id: string;
  piece_id: number;
  note: string;
  excerpt: string;
  /** The chapter, and the section if it is in one. */
  where: string;
}

/** The outline may not be there, or be a moment older than a new chapter. */
const chapterIn = (outline: OutlineData | null, id: number) => {
  const found = outline === null ? undefined : everyPiece(outline).find((p) => p.entry.id === id);
  return {
    name: found === undefined ? "A chapter" : numbered(found.entry),
    isAside: found?.shelf === "aside",
  };
};
const sectionIn = (outline: OutlineData | null, piece_id: number, heading_id: string | null) => {
  if (outline === null || heading_id === null) return null;
  const heading = findHeading(outline, { piece_id, heading_id });
  return heading === undefined ? null : titled(heading.title);
};

/** In the order of the book. What is set aside is not in it. */
export function claimsIn(notes: PieceNotes[], outline: OutlineData | null): Claim[] {
  return notes.flatMap(({ id: piece_id, needed }) => {
    const { name, isAside } = chapterIn(outline, piece_id);
    if (isAside) return [];
    return needed.map(({ heading_id, ...one }) => {
      const section = sectionIn(outline, piece_id, heading_id);
      return { ...one, piece_id, where: section === null ? name : `${name}, ${section}` };
    });
  });
}

export interface Citing {
  piece_id: number;
  /** The chapter, also one that is set aside, as its footnotes are kept too. */
  name: string;
  isAside: boolean;
  /** How many footnotes cite it there. */
  count: number;
  sections: { id: string; title: string; count: number }[];
}

export function citingOf(
  notes: PieceNotes[],
  outline: OutlineData | null,
  source: number,
): Citing[] {
  return notes.flatMap(({ id: piece_id, cited }) => {
    const here = cited.filter(({ source_id }) => source_id === source);
    if (here.length === 0) return [];
    const sections = here.flatMap(({ heading_id: id, count }) => {
      const title = sectionIn(outline, piece_id, id);
      return id === null || title === null ? [] : [{ id, title, count }];
    });
    const count = here.reduce((sum, one) => sum + one.count, 0);
    return [{ piece_id, ...chapterIn(outline, piece_id), count, sections }];
  });
}
