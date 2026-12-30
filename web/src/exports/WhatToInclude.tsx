import { useId, useMemo, useState } from "react";
import { isPart, numbered, titled } from "../writing/tree";
import type { OutlineData, Piece } from "../writing/types";
import type { Kind, Names, Only, Scope } from "./types";

interface Choice {
  what: "whole" | "some" | Only;
  /** Kept too while something else than some chapters is chosen. */
  pieces: ReadonlySet<number>;
  kind: Kind;
  names: Names;
}

const first: Choice = { what: "whole", pieces: new Set(), kind: "draft", names: "published" };
/** In the order in which they are shown. */
const parts: readonly (readonly [Choice["what"], string])[] = [
  ["whole", "The whole book"],
  ["some", "Only some chapters"],
  ["bibliography", "Only the bibliography"],
  ["index", "Only the index"],
];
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

export const onlyOf = ({ what }: Choice): Only | null =>
  what === "whole" || what === "some" ? null : what;

/** In the order of the book, and without what is no longer there. The bibliography and the index are
 * those of the whole book. */
export function useScope(outline: OutlineData | null, { what, pieces }: Choice): Scope {
  return useMemo(() => {
    if (what !== "some") return null;
    const all = outline === null ? [] : groupsOf(outline).flatMap((group) => group.pieces);
    return all.map(({ id }) => id).filter((id) => pieces.has(id));
  }, [outline, what, pieces]);
}

export function WhatToInclude(props: {
  outline: OutlineData | null;
  choice: Choice;
  onChoose: (choice: Choice) => void;
  labelledBy: string;
  hasIndex: boolean;
}) {
  const { outline, choice, onChoose, labelledBy, hasIndex } = props;
  const { what, pieces } = choice;
  const isSome = what === "some";
  const id = useId();
  const groups = useMemo(() => (outline === null ? [] : groupsOf(outline)), [outline]);
  // Word makes the index from the pages of the whole book, so it is no Word file by itself. What was
  // chosen stays, also if the last tag is gone meanwhile.
  const isOffered = (one: Choice["what"]) =>
    one !== "index" || what === one || (hasIndex && choice.kind === "draft");
  const toggle = (piece: number) => {
    const next = new Set(pieces);
    if (!next.delete(piece)) next.add(piece);
    onChoose({ ...choice, pieces: next });
  };
  return (
    <>
      <fieldset className="plain" aria-labelledby={labelledBy}>
        {parts
          .filter(([one]) => isOffered(one))
          .map(([one, name]) => (
            <label key={one} className="tick">
              <input
                type="radio"
                name={id}
                checked={what === one}
                onChange={() => {
                  onChoose({ ...choice, what: one });
                }}
              />
              {name}
            </label>
          ))}
      </fieldset>
      {isSome && outline === null && (
        <p className="loading" role="status">
          Opening the outline
        </p>
      )}
      {isSome && outline !== null && groups.length === 0 && (
        <p>There are no chapters yet. Add one in the outline.</p>
      )}
      {isSome && groups.length > 0 && (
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

const kinds: readonly (readonly [Kind, string, string])[] = [
  ["draft", "Editing draft (PDF)", "On letter paper, double-spaced, with line numbers"],
  [
    "word",
    "Word file",
    "A copy with the look of your book. What you change in it does not come back here, and its page numbers can differ from those of a PDF.",
  ],
];

export function WhatToMake(props: {
  choice: Choice;
  onChoose: (choice: Choice) => void;
  hasIndex: boolean;
}) {
  const { choice, onChoose, hasIndex } = props;
  const id = useId();
  return (
    <fieldset className="plain">
      <legend>What to make</legend>
      {kinds
        .filter(([kind]) => kind === "draft" || choice.what !== "index")
        .map(([kind, name, about]) => (
          <div key={kind}>
            <label className="tick">
              <input
                type="radio"
                name={id}
                aria-describedby={`${id}-${kind}`}
                checked={choice.kind === kind}
                onChange={() => {
                  onChoose({ ...choice, kind });
                }}
              />
              {name}
            </label>
            <p id={`${id}-${kind}`} className="quiet tick-about">
              {about}
              {kind === "word" &&
                hasIndex &&
                choice.what === "whole" &&
                " Word makes the index when you open the file. If it asks whether to update the fields, choose Yes."}
            </p>
          </div>
        ))}
    </fieldset>
  );
}

const ways: readonly (readonly [Names, string, string])[] = [
  [
    ...(["published", "Published names"] as const),
    "For readers. People who have a published name are called by it, wherever they are tagged.",
  ],
  ["real", "Real names", "For you. Everyone is called what you wrote."],
];

/** Offered once somebody has a published name. What was chosen stays, also if none has any more. */
export function NamesInFile(props: {
  choice: Choice;
  onChoose: (choice: Choice) => void;
  hasNames: boolean;
}) {
  const { choice, onChoose, hasNames } = props;
  const id = useId();
  if (!hasNames && choice.names === "published") return null;
  return (
    <fieldset className="plain">
      <legend>Names in this file</legend>
      {ways.map(([names, name, about]) => (
        <div key={names}>
          <label className="tick">
            <input
              type="radio"
              name={id}
              aria-describedby={`${id}-${names}`}
              checked={choice.names === names}
              onChange={() => {
                onChoose({ ...choice, names });
              }}
            />
            {name}
          </label>
          <p id={`${id}-${names}`} className="quiet tick-about">
            {about}
          </p>
        </div>
      ))}
    </fieldset>
  );
}
