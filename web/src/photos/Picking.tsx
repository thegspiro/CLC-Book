/** Below the wall while many are chosen: how many, and what can be done with them. */

import { useEffect, useRef, useState } from "react";
import { Button } from "../ui/Button";
import { count, counted } from "../writing/words";
import { ManyForm } from "./ManyForm";
import type { Short } from "./types";

/** As many as the server takes at once: MOST in server/clcbook/photos/many.py. */
export const MOST = 500;

interface Props {
  picked: ReadonlySet<number>;
  photos: Short[];
  /** Those on the wall just now. */
  shown: Short[];
  onPick: (picked: ReadonlySet<number>) => void;
  onDone: () => void;
}

export function Picking({ picked, photos, shown, onPick, onDone }: Props) {
  const [fills, setFills] = useState(false);
  const [asked, setAsked] = useState(false);
  // One that someone has removed meanwhile is no longer among them.
  const its = photos.filter(({ id, removed }) => picked.has(id) && !removed);
  const here = new Set(shown.map(({ id }) => id));
  const hidden = its.filter(({ id }) => !here.has(id)).length;
  const why =
    its.length === 0
      ? "Choose one or more photos first."
      : its.length > MOST
        ? `Up to ${MOST} can be filled in at once.`
        : null;

  const latest = useRef(onDone);
  useEffect(() => {
    latest.current = onDone;
  });
  useEffect(() => {
    const look = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // It closes a dialog, and empties the search.
      if (event.target instanceof Element && event.target.closest("dialog, input, select")) return;
      latest.current();
    };
    document.addEventListener("keydown", look);
    return () => {
      document.removeEventListener("keydown", look);
    };
  }, []);

  const isAll = shown.length > 0 && shown.slice(0, MOST).every(({ id }) => picked.has(id));
  return (
    <div className="source-save-bar photo-picking" role="group" aria-label="The chosen photos">
      <p role="status">
        <span>
          {its.length === 0 ? "None chosen" : `${counted(its.length, "photo")} chosen`}
          {hidden > 0 && `, ${count(hidden)} of them not shown now`}
        </span>
        {asked && why !== null && <span className="photo-picking-why">{why}</span>}
      </p>
      <div className="photo-ways">
        <Button
          kind="main"
          onClick={() => {
            setAsked(why !== null);
            setFills(why === null);
          }}
        >
          Fill in
        </Button>
        {!isAll && shown.length > 0 && (
          <Button
            onClick={() => {
              onPick(new Set([...picked, ...shown.slice(0, MOST).map(({ id }) => id)]));
            }}
          >
            {shown.length > MOST ? `Select the first ${MOST}` : `Select all ${count(shown.length)}`}
          </Button>
        )}
        {its.length > 0 && (
          <Button
            onClick={() => {
              onPick(new Set());
            }}
          >
            Select none
          </Button>
        )}
        <Button onClick={onDone}>Done</Button>
      </div>
      {fills && (
        <ManyForm
          photos={its}
          onClose={() => {
            setFills(false);
          }}
          onDone={onDone}
        />
      )}
    </div>
  );
}
