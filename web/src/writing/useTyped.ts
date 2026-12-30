import { useId, useLayoutEffect, useRef, useState } from "react";
import { LEFT_MS, sentWords, type Stored } from "./sent";
import { newVisit } from "./visits";

/**
 * A field whose words go into the text, or the outline, at every key. What comes from elsewhere,
 * such as undo in the text, is shown in it too, but not in the middle of a word that is composed.
 */
export function useTyped(value: string, onChange: (words: string, visit: number) => Stored) {
  const id = useId();
  const [text, setText] = useState(value);
  const [sent] = useState(sentWords);
  const visit = useRef(0);
  const latest = useRef(value);
  const composing = useRef(false);
  /** Something came from elsewhere while a word was composed. */
  const waits = useRef(false);
  const left = useRef<ReturnType<typeof setTimeout>>(undefined);
  const hasFocus = () => document.activeElement?.id === id;
  useLayoutEffect(() => {
    if (latest.current === value) return;
    latest.current = value;
    const isOwn = sent.isOwn(value);
    if (hasFocus() && (isOwn || sent.isAhead())) return;
    if (composing.current) waits.current = true;
    else setText(value);
  });
  useLayoutEffect(
    () => () => {
      clearTimeout(left.current);
    },
    [],
  );
  return {
    id,
    value: text,
    onFocus: () => {
      visit.current = newVisit();
      sent.clear();
    },
    onBlur: () => {
      composing.current = false;
      clearTimeout(left.current);
      // What was undone before the text had told of it was never told at all.
      left.current = setTimeout(() => {
        if (hasFocus() || sent.isAhead()) return;
        sent.clear();
        waits.current = false;
        setText(latest.current);
      }, LEFT_MS);
    },
    onCompositionStart: () => {
      composing.current = true;
    },
    onCompositionEnd: () => {
      composing.current = false;
      if (!waits.current) return;
      waits.current = false;
      setText(latest.current);
    },
    onChange: (event: { target: { value: string } }) => {
      const words = event.target.value;
      if (waits.current) {
        setText(words);
        return;
      }
      const stored = onChange(words, visit.current);
      if (stored === false) return;
      sent.add(words, stored);
      setText(words);
    },
  };
}
