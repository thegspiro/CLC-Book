/** Chooses a photo of the library for the text. */

import { useEffect, useRef, useState } from "react";
import { usePhotos } from "../../photos/PhotosProvider";
import type { Short } from "../../photos/types";
import { Wall } from "../../photos/Wall";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";

export const PHOTO_NAME = "Put a photo into the text";

interface Props {
  /** The words of the problem, or null if it is done. */
  onPick: (photo: Short) => string | null;
  onClose: () => void;
}

export function PhotoDialog({ onPick, onClose }: Props) {
  const [problem, setProblem] = useState<string | null>(null);
  const isThere = usePhotos(false).photos !== null;
  const wasThere = useRef(isThere);
  // The field to search in comes with the photos, after the dialog has given the focus.
  useEffect(() => {
    if (!isThere || wasThere.current) return;
    wasThere.current = true;
    document.querySelector<HTMLElement>("dialog[open] [data-focus]")?.focus();
  }, [isThere]);
  return (
    <Dialog title={PHOTO_NAME} onClose={onClose}>
      <Wall
        head={<Button onClick={onClose}>Cancel</Button>}
        onChoose={(photo) => {
          setProblem(onPick(photo));
        }}
      />
      {problem !== null && (
        <p role="alert" className="field-error">
          {problem}
        </p>
      )}
    </Dialog>
  );
}
