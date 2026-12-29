import { useId, useMemo, useState } from "react";
import { isPart, numbered, titled } from "../writing/tree";
import type { OutlineData, Piece } from "../writing/types";
import type { Scope } from "./types";

interface Choice {
  isWhole: boolean;
  /** Kept too while the whole book is chosen. */
  pieces: ReadonlySet<number>;
}

const first: Choice = { isWhole: true, pieces: new Set() };
// Of each person, for as long as the page is open: Review leads away from it and back.
const choices = new Map<string, Choice>();
export const forgetChoices = () => {
  choices.clear();
};

export function useChoice(userKey: string) {
  const [choice, setChoice] = useState(() => choices.get(userKey) ?? first);
  return [
    choice,
    (now: Choice) => {
      choices.set(userKey, now);
      setChoice(now);
    },
  ] as const;
}

interface Group {
  name: string;
  pieces: Piece[];
}

/** What can be chosen, as it stands in the book. What is set aside is never printed. */
export function groupsOf(outline: OutlineData): Group[] {
  const groups: Group[] = [{ name: "Before the chapters", pieces: outline.front }];
  /** The chapters without a part that stand together, if the last entry was one of them. */
  let open: Piece[] | null = null;
  for (const entry of outline.body) {
    if (isPart(entry)) {
      groups.push({ name: titled(entry.title), pieces: entry.chapters });
      open = null;
    } else if (open === null) {
      open = [entry];
      groups.push({ name: "Chapters", pieces: open });
    } else open.push(entry);
  }
  groups.push({ name: "After the chapters", pieces: outline.back });
  groups.push({ name: "Loose pieces", pieces: outline.loose });
  return groups.filter(({ pieces }) => pieces.length > 0);
}

/** In the order of the book, and without what is no longer there. */
export function useScope(outline: OutlineData | null, { isWhole, pieces }: Choice): Scope {
  return useMemo(() => {
    if (isWhole) return null;
    const all = outline === null ? [] : groupsOf(outline).flatMap((group) => group.pieces);
    return all.map(({ id }) => id).filter((id) => pieces.has(id));
  }, [outline, isWhole, pieces]);
}

export function WhatToInclude(props: {
  outline: OutlineData | null;
  choice: Choice;
  onChoose: (choice: Choice) => void;
  labelledBy: string;
}) {
  const { outline, choice, onChoose, labelledBy } = props;
  const { isWhole, pieces } = choice;
  const id = useId();
  const groups = useMemo(() => (outline === null ? [] : groupsOf(outline)), [outline]);
  const toggle = (piece: number) => {
    const next = new Set(pieces);
    if (!next.delete(piece)) next.add(piece);
    onChoose({ isWhole, pieces: next });
  };
  return (
    <>
      <fieldset className="plain" aria-labelledby={labelledBy}>
        {[true, false].map((whole) => (
          <label key={`${whole}`} className="tick">
            <input
              type="radio"
              name={id}
              checked={isWhole === whole}
              onChange={() => {
                onChoose({ isWhole: whole, pieces });
              }}
            />
            {whole ? "The whole book" : "Only some chapters"}
          </label>
        ))}
      </fieldset>
      {!isWhole && outline === null && (
        <p className="loading" role="status">
          Opening the outline
        </p>
      )}
      {!isWhole && outline !== null && groups.length === 0 && (
        <p>There are no chapters yet. Add one in the outline.</p>
      )}
      {!isWhole && groups.length > 0 && (
        <fieldset className="plain places choose-pieces" aria-label="Which ones">
          {groups.map(({ name, pieces: ones }, at) => (
            <div key={at} role="group" aria-labelledby={`${id}-${at}`}>
              <p id={`${id}-${at}`} className="place-title">
                {name}
              </p>
              {ones.map((piece) => (
                <label key={piece.id} className="place">
                  <input
                    type="checkbox"
                    checked={pieces.has(piece.id)}
                    onChange={() => {
                      toggle(piece.id);
                    }}
                  />
                  {numbered(piece)}
                </label>
              ))}
            </div>
          ))}
        </fieldset>
      )}
    </>
  );
}
