/** What is open for writing somewhere, said before a tag or a photo is put in it. */

import { useEffect, useRef } from "react";
import { Notice } from "../ui/Notice";
import { namesOf } from "../writing/UnsentWords";
import type { OpenPiece } from "./types";

/** A window that was just left may still be on its way out. After that there is no hurry. */
const SOON_MS = 2_000;
const LATER_MS = 15_000;

interface Props {
  open: OpenPiece[];
  onLook: () => void;
  /** Photos leave out what is open, and tags do not where it is one's own. */
  photos?: boolean;
}

export function OpenPieces({ open, onLook, photos = false }: Props) {
  const look = useRef(onLook);
  useEffect(() => {
    look.current = onLook;
  });
  // For as long as there is something to warn of, it is asked whether that is still so, also if
  // one of these looks fails.
  const isLater = useRef(false);
  useEffect(() => {
    if (open.length === 0) return;
    const again = () => {
      if (document.visibilityState === "visible") look.current();
    };
    let timer = setTimeout(goOn, isLater.current ? LATER_MS : SOON_MS);
    function goOn() {
      again();
      timer = setTimeout(goOn, LATER_MS);
    }
    isLater.current = true;
    document.addEventListener("visibilitychange", again);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", again);
    };
  }, [open]);

  const titles = (mine: boolean) => open.filter((one) => one.mine === mine).map((one) => one.title);
  const [own, others] = [titles(true), titles(false)];
  return (
    <>
      {own.length > 0 && (
        <Notice tone="attention">
          <p dir="auto">
            You have {namesOf(own)} open for writing in another window or on another device. Close{" "}
            {own.length === 1 ? "it" : "them"} there before you put{" "}
            {photos
              ? "the photos in. As long as it is open, its photos wait."
              : `a tag in ${own.length === 1 ? "it" : "one of them"}. What is typed there after that goes to the earlier versions, and not into the text.`}
          </p>
        </Notice>
      )}
      {others.length > 0 && (
        <Notice tone="info">
          <p dir="auto">
            Someone else is writing in {namesOf(others)}.{" "}
            {photos ? "Photos wait" : "No tag can be put there"} until they have paused.
          </p>
        </Notice>
      )}
    </>
  );
}
