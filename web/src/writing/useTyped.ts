import { useId, useRef, useState } from "react";
import { newVisit } from "./visits";

/**
 * A field whose words go into the text, or the outline, at every key. What comes from elsewhere,
 * such as undo in the text, is shown, but never put into what is being typed.
 */
export function useTyped(value: string, onChange: (words: string, visit: number) => void) {
  const id = useId();
  const [text, setText] = useState(value);
  const visit = useRef(0);
  const [known, setKnown] = useState(value);
  if (known !== value) {
    setKnown(value);
    if (document.activeElement?.id !== id) setText(value);
  }
  return {
    id,
    value: text,
    onFocus: () => {
      visit.current = newVisit();
    },
    onChange: (event: { target: { value: string } }) => {
      setText(event.target.value);
      onChange(event.target.value, visit.current);
    },
  };
}
