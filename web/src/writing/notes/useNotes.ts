/** The footnotes of a text as the book prints them. */

import type { Editor } from "@tiptap/core";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { whenCalm } from "../../calm";
import { useFormatter, type Formatter, type Run } from "../../sources/formatter";
import { useSources } from "../../sources/SourcesProvider";
import type { Source } from "../../sources/types";
import { lineFor } from "../../sources/words";
import type { Doc } from "../types";
import { allNotes } from "./numbers";
import { isFootnote, type FootnoteAttrs } from "./shape";
import { byName, type Say } from "./words";

export interface NoteLine {
  id: string;
  number: number;
  runs: readonly Run[];
  /** The sources it cites that are not in the list. */
  missing: readonly number[];
  unsure: boolean;
}

export interface Printed {
  lines: readonly NoteLine[];
  /** Null once they are as the book prints them. Failed: they are only in plain words. */
  wait: "loading" | "failed" | null;
  say: Say;
}

const parts = ({ parts }: Pick<FootnoteAttrs, "parts">) => parts;

/** In the order of the text, as the first citation of a source is not like the ones after it. */
function printedBy(
  formatter: Formatter | "failed" | null,
  sources: Source[] | null,
  notes: readonly FootnoteAttrs[],
  plainly: Say,
): Printed {
  const inWords = (wait: "loading" | "failed"): Printed => ({
    lines: notes.map((note, index) => ({
      ...{ id: note.id, unsure: note.unsure, number: index + 1, missing: [] },
      runs: plainly(note).map(({ text, bold, italic }) => ({
        ...{ text, ...(bold === true ? { bold } : {}), ...(italic === true ? { italic } : {}) },
      })),
    })),
    ...{ wait, say: plainly },
  });
  if (notes.length === 0) return { lines: [], wait: null, say: plainly };
  if (formatter === "failed") return inWords("failed");
  if (formatter === null || sources === null) return inWords("loading");
  try {
    // All sources, the removed ones too: a note that cites one prints as before.
    const made = formatter.chapter([...notes], sources);
    const known = new WeakMap(
      notes.map((note, index) => [parts(note), made[index]?.runs ?? []] as const),
    );
    return {
      lines: made.map(({ id, runs, missing }, index) => ({
        ...{ id, runs, missing, number: index + 1, unsure: notes[index]?.unsure ?? false },
      })),
      wait: null,
      say: (note) => known.get(parts(note)) ?? plainly(note),
    };
  } catch (error) {
    console.error(error);
    return inWords("failed");
  }
}

/** Neither the sources nor the formatter is fetched for a text that cites nothing. */
export function usePrinter(isWanted: boolean) {
  const { sources, edition, error, reload, busy } = useSources(isWanted);
  const { formatter, tryAgain } = useFormatter(isWanted && sources !== null ? edition : null);
  const hasFailed = sources === null && error !== null && !busy;
  const print = useMemo(() => {
    const all = new Map(sources?.map((one) => [one.id, one]));
    const plainly = byName((id) => {
      const one = all.get(id);
      if (one === undefined) return null;
      const { who, what } = lineFor(one);
      return [who, what].filter((words) => words !== "").join(", ");
    });
    const is = hasFailed ? "failed" : formatter;
    return (notes: readonly FootnoteAttrs[]) => printedBy(is, sources, notes, plainly);
  }, [formatter, sources, hasFailed]);
  return {
    ...{ print, sources, reload },
    tryAgain: () => {
      if (sources === null) void reload();
      else tryAgain();
    },
  };
}

/** Those of a text that is only read. */
export function footnotesIn(text: Doc): FootnoteAttrs[] {
  const found: FootnoteAttrs[] = [];
  const look = (node: { type?: unknown; attrs?: unknown; content?: unknown }) => {
    if (node.type === "footnote" && isFootnote(node.attrs)) found.push(node.attrs);
    if (Array.isArray(node.content)) (node.content as object[]).forEach(look);
  };
  look(text);
  return found;
}

/** So long after the last change they are put in their printed form, and never at a key. */
const REST_MS = 400;

const none: readonly FootnoteAttrs[] = [];
interface Rested {
  notes: readonly FootnoteAttrs[];
  /** Whether there is any, also one that only needs a source. */
  any: boolean;
}

function useRested(editor: Editor | null): Rested {
  const [rested, setRested] = useState<Rested>({ notes: none, any: false });
  useLayoutEffect(() => {
    if (editor === null) return;
    const look = () => {
      if (editor.isDestroyed) return;
      const all = allNotes(editor.state.doc);
      const notes = all
        .filter(({ node }) => node.type.name === "footnote")
        .map(({ node }) => node.attrs as FootnoteAttrs);
      setRested((before) => {
        // What was not changed is the same object still.
        const isSame =
          before.notes.length === notes.length &&
          before.notes.every((note, index) => note === notes[index]);
        return isSame && before.any === all.length > 0 ? before : { notes, any: all.length > 0 };
      });
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (!transaction.docChanged) return;
      clearTimeout(timer);
      timer = setTimeout(look, REST_MS);
    };
    look();
    editor.on("transaction", later);
    return () => {
      clearTimeout(timer);
      editor.off("transaction", later);
    };
  }, [editor]);
  return rested;
}

export function useNotes(editor: Editor | null) {
  const { notes, any } = useRested(editor);
  const { print: latest, sources, reload, tryAgain } = usePrinter(any);
  // The first time after the sources have come takes a second or so for many of them, and that
  // must not be in the middle of a word.
  const [print, setPrint] = useState(() => latest);
  useEffect(
    () =>
      whenCalm(() => {
        setPrint(() => latest);
      }),
    [latest],
  );
  const printed = useMemo(() => print(notes), [print, notes]);
  // For what is copied.
  useEffect(() => {
    if (editor !== null && !editor.isDestroyed) editor.storage.notes.runsOf = printed.say;
  }, [editor, printed]);
  // One that is not in the list may have been added since, in another window.
  const asked = useRef(new Set<number>());
  useEffect(() => {
    const missing = printed.lines.flatMap((line) => line.missing);
    if (missing.every((id) => asked.current.has(id))) return;
    for (const id of missing) asked.current.add(id);
    void reload();
  });
  return { ...printed, sources, tryAgain };
}
export type Notes = ReturnType<typeof useNotes>;
