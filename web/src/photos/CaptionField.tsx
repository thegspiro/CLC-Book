import { useId, type ComponentProps } from "react";
import { NoteWords, type Words } from "../writing/notes/NoteWords";
import type { Caption } from "./types";

interface Props {
  value: Caption;
  onChange: (caption: Caption) => void;
  /** Under it. */
  help?: string | undefined;
  error?: string | null;
  onEnter?: () => void;
  onMade?: ComponentProps<typeof NoteWords>["onMade"];
  /** It cannot be written in just now. */
  isFixed?: boolean;
}

/** A caption, with bold and italic. For another photo, give it another key. */
export function CaptionField({
  value,
  onChange,
  help,
  error = null,
  onEnter,
  onMade,
  isFixed = false,
}: Props) {
  const id = useId();
  const said = error ?? help;
  return (
    <div className="field photo-caption" data-field="caption">
      <span className="photo-label" aria-hidden="true">
        Caption
      </span>
      <NoteWords
        label="Caption"
        value={value as Words}
        editable={!isFixed}
        isNew // so that it may be empty
        onlyLooks
        about={said === undefined ? undefined : id}
        {...(onEnter && { onEnter })}
        {...(onMade && { onMade })}
        onChange={(words) => {
          onChange(words as unknown as Caption);
          return true;
        }}
      />
      {said !== undefined && (
        <p id={id} className={error === null ? "quiet" : "field-error"}>
          {error === null ? said : <span role="alert">{error}</span>}
        </p>
      )}
    </div>
  );
}
