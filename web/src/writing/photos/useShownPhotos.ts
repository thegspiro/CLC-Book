/** What the library says of the photos in a text, read before the text is shown. */

import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { Doc } from "../types";
import { photoFacts, type AllFacts, type PhotoFacts } from "./facts";
import { isPhoto, PHOTO } from "./shape";

/** So long a text waits for the sizes of its photos. Later, they would move what someone reads. */
const HOLD_MS = 1_500;

function numbersIn(text: Doc | null): number[] {
  const blocks = (text as { content?: { type?: string; attrs?: unknown }[] } | null)?.content ?? [];
  const found = blocks.flatMap(({ type, attrs }) =>
    type === PHOTO && isPhoto(attrs) ? [attrs.photo_id] : [],
  );
  return [...new Set(found)];
}

/**
 * How high a photo may be. The keys of a phone make the window lower, and must not make the photos
 * smaller with it: the text would move under the finger.
 */
function usePhotoHeight(): void {
  useLayoutEffect(() => {
    const { style } = document.documentElement;
    let wide = 0;
    const measure = () => {
      if (window.innerWidth === wide) return;
      wide = window.innerWidth;
      style.setProperty("--photo-high", `${Math.round(window.innerHeight * 0.72)}px`);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("resize", measure);
      style.removeProperty("--photo-high");
    };
  }, []);
}

/** `text`: as it is opened, or null until it is there. */
export function useShownPhotos(piece: number, text: Doc | null) {
  const [facts] = useState<AllFacts>(() => photoFacts(piece));
  const [waited, setWaited] = useState<Doc | null>(null);
  const ids = useMemo(() => numbersIn(text), [text]);
  const isReady = waited === text || ids.every((id) => facts.of(id) !== null);
  usePhotoHeight();
  useEffect(() => {
    if (isReady) return;
    let isCurrent = true;
    const end = () => {
      if (isCurrent) setWaited(text);
    };
    const timer = setTimeout(end, HOLD_MS);
    void facts.read(ids).then(end);
    return () => {
      isCurrent = false;
      clearTimeout(timer);
    };
  }, [facts, ids, text, isReady]);
  return { facts, isReady };
}

/** What is known of one of them now. */
export function useKnown(facts: PhotoFacts, id: number | null) {
  return useSyncExternalStore(facts.watch, () => (id === null ? null : facts.of(id)));
}
