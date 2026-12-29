/** "Cite a source": which one and where in it, and then the footnote is where the cursor was. */

import type { Editor } from "@tiptap/core";
import { useState } from "react";
import { Dialog } from "../../ui/Dialog";
import { insertFootnote } from "./commands";
import { FULL } from "./NotePanel";
import { SourcePicker } from "./SourcePicker";

/** The place cannot be known any more, so nothing is put anywhere. */
const ELSEWHERE =
  "This text was opened in another place, or again here, so the footnote was not put in. Press Cancel, and Continue here if that is shown. Then put the cursor where it goes, and cite again. The source comes first in the list.";

interface Props {
  editor: Editor;
  editable: boolean;
  onClose: () => void;
}

export function CiteDialog({ editor, editable, onClose }: Props) {
  // The cursor stays in it while the dialog has the keys. One that is made later has another.
  const [begun] = useState(editor);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <Dialog title="Cite a source" onClose={onClose}>
      <SourcePicker
        done="Put the footnote in"
        problem={problem}
        onCancel={onClose}
        onDone={(picked) => {
          if (editor !== begun || !editable || !editor.isEditable) {
            setProblem(ELSEWHERE);
            return;
          }
          const part = { type: "source" as const, prefix: "", suffix: "", ...picked };
          if (insertFootnote(editor, [part]) === null) setProblem(FULL);
          else onClose();
        }}
      />
    </Dialog>
  );
}
