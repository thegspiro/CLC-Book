/** The footnotes of a text as the book prints them. */

import type { Editor } from "@tiptap/core";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { whenCalm } from "../../calm";
import { askBeside, canAskBeside, startAgain } from "../../sources/beside";
import { useFormatter, type Formatter, type Run } from "../../sources/formatter";
import { useSources } from "../../sources/SourcesProvider";
import type { Edition, Source } from "../../sources/types";
import { lineFor } from "../../sources/words";
import type { FormattedNote } from "../../../../citations/src/types.ts";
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

type Made = readonly FormattedNote[] | "failed" | null;

/** `made`: the notes in their printed form, in the same order, or null for as long as it is made. */
function printedBy(made: Made, notes: readonly FootnoteAttrs[], plainly: Say): Printed {
  if (notes.length === 0) return { lines: [], wait: null, say: plainly };
  if (made === null || made === "failed")
    return {
      lines: notes.map((note, index) => ({
        ...{ id: note.id, unsure: note.unsure, number: index + 1, missing: [] },
        runs: plainly(note).map(({ text, bold, italic }) => ({
          ...{ text, ...(bold === true ? { bold } : {}), ...(italic === true ? { italic } : {}) },
        })),
      })),
      ...{ wait: made ?? "loading", say: plainly },
    };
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
}

/** In the order of the text, as the first citation of a source is not like the ones after it. */
function makeHere(
  formatter: Formatter,
  notes: readonly FootnoteAttrs[],
  sources: Source[],
): FormattedNote[] | "failed" {
  try {
    return formatter.chapter([...notes], sources);
  } catch (error) {
    console.error(error);
    return "failed";
  }
}

type Texts = readonly (readonly FootnoteAttrs[])[];
interface Beside {
  edition: Edition;
  sources: Source[];
  made: Map<readonly FootnoteAttrs[], FormattedNote[] | "failed">;
}

/**
 * Made beside the page, as many of them take a while. Null until the first of them are.
 * `onNone`: that cannot be done here.
 */
function useBeside(
  edition: Edition | null,
  sources: Source[] | null,
  texts: Texts,
  onNone: () => void,
) {
  const [found, setFound] = useState<Beside | null>(null);
  const [tries, setTries] = useState(0);
  const latest = useRef(onNone);
  useLayoutEffect(() => {
    latest.current = onNone;
  });
  /** One after the other: what is not wanted any more by the time it is its turn is not made. */
  const queue = useRef(Promise.resolve());
  useEffect(() => {
    if (edition === null || sources === null) return;
    let isWanted = true;
    queue.current = queue.current.then(async () => {
      const made: Beside["made"] = new Map();
      for (const notes of texts) {
        if (!isWanted) return;
        // All sources, the removed ones too: a note that cites one prints as before.
        const is = notes.length === 0 ? [] : await askBeside(edition, notes, sources);
        if (is === "none") {
          latest.current();
          return;
        }
        made.set(notes, is);
      }
      if (isWanted) setFound({ edition, sources, made });
    });
    return () => {
      isWanted = false;
    };
  }, [edition, sources, texts, tries]);
  return {
    found: found?.edition === edition && found.sources === sources ? found.made : null,
    tryAgain: () => {
      startAgain();
      setFound(null);
      setTries(tries + 1);
    },
  };
}

/**
 * For the notes of these texts, which are the same list as long as nothing in them is changed.
 * Neither the sources nor the formatter is fetched for one that cites nothing.
 */
export function usePrinter(isWanted: boolean, texts: Texts) {
  const { sources, edition, error, reload, busy } = useSources(isWanted);
  const [isHere, setHere] = useState(() => !canAskBeside());
  const wanted = isWanted && sources !== null ? edition : null;
  const { formatter, tryAgain } = useFormatter(isHere ? wanted : null);
  const beside = useBeside(isHere ? null : wanted, sources, texts, () => {
    setHere(true);
  });
  const { found } = beside;
  const hasFailed = sources === null && error !== null && !busy;
  const print = useMemo(() => {
    const all = new Map(sources?.map((one) => [one.id, one]));
    const plainly = byName((id) => {
      const one = all.get(id);
      if (one === undefined) return null;
      const { who, what } = lineFor(one);
      return [who, what].filter((words) => words !== "").join(", ");
    });
    const makeOf = (notes: readonly FootnoteAttrs[]): Made => {
      if (hasFailed || (isHere && formatter === "failed")) return "failed";
      if (!isHere) return found?.get(notes) ?? null;
      if (formatter === null || formatter === "failed" || sources === null) return null;
      return notes.length === 0 ? [] : makeHere(formatter, notes, sources);
    };
    return (notes: readonly FootnoteAttrs[]) => printedBy(makeOf(notes), notes, plainly);
  }, [isHere, formatter, found, sources, hasFailed]);
  return {
    ...{ print, sources, reload, isHere },
    tryAgain: () => {
      if (sources === null) void reload();
      else if (isHere) tryAgain();
      else beside.tryAgain();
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
  const texts = useMemo(() => [notes], [notes]);
  const { print: latest, sources, reload, isHere, tryAgain } = usePrinter(any, texts);
  // Where the page makes them itself, the first time after the sources have come takes a second or
  // so for many of them, and that must not be in the middle of a word.
  const [print, setPrint] = useState(() => latest);
  useEffect(
    () =>
      whenCalm(() => {
        setPrint(() => latest);
      }),
    [latest],
  );
  const now = useMemo(() => (isHere ? print : latest)(notes), [isHere, print, latest, notes]);
  // Those from before stay until the new ones are made.
  const [before, setBefore] = useState({ editor, printed: now });
  if (now.wait !== "loading" && before.printed !== now) setBefore({ editor, printed: now });
  const isKept = now.wait === "loading" && before.editor === editor;
  const printed =
    isKept && before.printed.wait === null && before.printed.lines.length > 0
      ? before.printed
      : now;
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
