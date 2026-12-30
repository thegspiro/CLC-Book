/** A date as people write it, with how it was read. */

import { useEffect, useRef, useState, type ComponentProps } from "react";
import { Field } from "../ui/Field";
import { tidy } from "./form";
import { dateWords, parseDate } from "./formatter";

interface Props extends Omit<ComponentProps<typeof Field>, "type"> {
  /** What is said of words that are no date. */
  unread: string;
  /** Says how it was read only if that is not how it was typed. */
  isBrief?: boolean;
}

export function DateField({ unread, isBrief = false, hint, value, ...rest }: Props) {
  const read = understood(value, unread, isBrief);
  return (
    <>
      <Field {...rest} hint={read ?? hint} value={value} autoComplete="off" />
      <Said words={read ?? ""} />
    </>
  );
}

/** How a date was read, so that a wrong month is seen at once. */
function understood(typed: string, unread: string, isBrief: boolean): string | undefined {
  const date = parseDate(tidy(typed));
  if (date === null) return undefined;
  if ("literal" in date) return unread;
  const words = dateWords(date);
  return isBrief && words === tidy(typed) ? undefined : `Read as ${words}`;
}

/** A pause in typing, so that not every letter is spoken over. */
const PAUSE_MS = 800;

/** Says it aloud when it has changed, and not what was there from the beginning. */
function Said({ words }: { words: string }) {
  const [said, setSaid] = useState("");
  const last = useRef(words);
  useEffect(() => {
    if (last.current === words) return;
    const pause = setTimeout(() => {
      last.current = words;
      setSaid(words);
    }, PAUSE_MS);
    return () => {
      clearTimeout(pause);
    };
  }, [words]);
  return (
    <p className="sr-only" aria-live="polite">
      {said}
    </p>
  );
}
