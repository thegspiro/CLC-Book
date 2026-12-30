/** What several of the steps have in common. */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Runs } from "../sources/Runs";
import type { Run } from "../sources/formatter";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { count, counted } from "../writing/words";
import type { Desk } from "./desk";
import type { TextNode } from "./types";
import { usePages } from "./usePages";

/** As it was typed, with its italics. */
export const typedRuns = (content: readonly TextNode[]) =>
  content.map(({ text, marks = [] }) => {
    const has = (type: string) => marks.some((mark) => mark.type === type);
    return { text, bold: has("bold"), italic: has("italic") };
  });

/** What a footnote would say after the changes suggested in it, and what becomes of them. */
export function Suggested(props: {
  words: string | null;
  /** Whether a source is proposed or being chosen for it, or confirmed. */
  source: "open" | "confirmed" | null;
}) {
  const { words, source } = props;
  if (words === null) return null;
  return (
    <div className="import-lost">
      {words === "" ? (
        <p>With the suggested changes, nothing is left of this footnote.</p>
      ) : (
        <p dir="auto">
          With the suggested changes: <q>{words}</q>
        </p>
      )}
      {source !== null && (
        <p>
          {source === "open"
            ? "If you confirm the footnote as a source, these changes are not brought along. “Keep my words” keeps them."
            : "It is confirmed as a source, so these changes are not brought along."}
        </p>
      )}
    </div>
  );
}

/** Its words, or that they are not there yet. What was there before stays until then. */
export function Printed({ runs }: { runs: readonly Run[] | "failed" | null }) {
  const [last, setLast] = useState(runs);
  if (runs !== null && runs !== last) setLast(runs);
  const shown = runs ?? last;
  if (shown === null) return <span className="quiet">Getting it ready</span>;
  if (shown === "failed") return <span className="quiet">This cannot be shown just now.</span>;
  return <Runs runs={shown} />;
}

/** Said once on a page, and not beside each. */
export function FormatterFailed({ desk }: { desk: Desk }) {
  if (desk.formatter !== "failed") return null;
  return (
    <div className="import-failed">
      <p>How it will print could not be loaded. You can still go on without it.</p>
      <Button onClick={desk.tryAgain}>Try again</Button>
    </div>
  );
}

/** Takes the place of the buttons once there is an answer. */
export function Answered(props: {
  children: ReactNode;
  /** What it is taken back from, for those who cannot see where the button is. */
  about: string;
  onTakeBack: () => void;
}) {
  const { children, about, onTakeBack } = props;
  return (
    <p className="import-answered">
      <Icon name="check" />
      <span>{children}</span>
      <button type="button" className="link-button" onClick={onTakeBack}>
        Take back <span className="sr-only">what you decided about {about}</span>
      </button>
    </p>
  );
}

/** Where the focus goes after an answer, as the button for it is gone. */
export interface Moves {
  /** To the next one that is left, or to the end of the page. */
  on: (from: string) => void;
  /** To this one. */
  to: (item: string) => void;
}

/** A long list, a page at a time. For another list give it another key. */
export function Paged(props: {
  ids: readonly string[];
  /** Whether it is in the list at all. What is answered stays until the page is turned. */
  isWanted: (id: string) => boolean;
  /** Whether nobody has answered it yet. */
  isLeft: (id: string) => boolean;
  /** What one of them is called, and several. */
  what: readonly [string, string];
  /** What it says in place of a list, if there are none. */
  none: string;
  children: (id: string, moves: Moves) => ReactNode;
  /** One answer for all of the page that can have it. */
  all?: {
    may: (id: string) => boolean;
    label: (count: number) => string;
    give: (ids: readonly string[], onUndo: () => void) => void;
  };
  /** Below the last page. */
  end?: ReactNode;
  /** Told what is on the page. */
  onShown?: (ids: readonly string[]) => void;
}) {
  const { ids, isWanted, isLeft, what, none, children, all, end, onShown } = props;
  const [one, many] = what;
  const pages = usePages(ids, isWanted);
  const { shown, more, others, isRound, hasEarlier } = pages;
  const told = useRef<readonly string[] | null>(null);
  useEffect(() => {
    if (told.current === shown) return;
    told.current = shown;
    onShown?.(shown);
  });
  const box = useRef<HTMLDivElement>(null);
  const [wanted, setWanted] = useState<{ place: string } | null>(null);
  useEffect(() => {
    if (wanted === null) return;
    const places = [...(box.current?.querySelectorAll<HTMLElement>("[data-place]") ?? [])];
    const place = places.find((one) => one.dataset.place === wanted.place);
    if (wanted.place === TOP) place?.scrollIntoView({ block: "start" });
    place?.focus();
  }, [wanted]);
  const go = (place: string) => {
    setWanted({ place });
  };
  const moves: Moves = {
    to: go,
    on: (from) => {
      const at = shown.indexOf(from);
      go(shown.slice(at + 1).find(isLeft) ?? shown.slice(0, Math.max(0, at)).find(isLeft) ?? END);
    },
  };
  const turn = (how: "next" | "earlier") => {
    pages[how]();
    go(TOP);
  };
  const can = all === undefined ? [] : shown.filter((id) => isLeft(id) && all.may(id));
  return (
    <div ref={box} className="import-page">
      <h2 className="import-count" data-place={TOP} tabIndex={-1}>
        {shown.length === 0
          ? none
          : others === 0
            ? counted(shown.length, one, many)
            : `${count(shown.length)} of ${counted(shown.length + others, one, many)}`}
      </h2>
      {shown.length > 0 && (
        <ul className="import-list">
          {shown.map((id) => (
            <li key={id} className="import-row" data-place={id} tabIndex={-1}>
              {children(id, moves)}
            </li>
          ))}
        </ul>
      )}
      <div className="import-end" data-place={END} tabIndex={-1} role="group" aria-label="Go on">
        {all !== undefined && can.length > 1 && (
          <Button
            onClick={() => {
              const isTurned = more > 0;
              all.give(can, () => {
                if (isTurned) pages.earlier();
                go(TOP);
              });
              if (isTurned) turn("next");
              else go(END);
            }}
          >
            {all.label(can.length)}
          </Button>
        )}
        {more > 0 && (
          <Button
            onClick={() => {
              turn("next");
            }}
          >
            {isRound ? `Go to the ${count(more)} you passed over` : `Show the next ${count(more)}`}
          </Button>
        )}
        {hasEarlier && (
          <Button
            onClick={() => {
              turn("earlier");
            }}
          >
            Back to the page before
          </Button>
        )}
        {more === 0 && end}
      </div>
    </div>
  );
}

/** They are no ids. */
const TOP = "top";
const END = "end";
