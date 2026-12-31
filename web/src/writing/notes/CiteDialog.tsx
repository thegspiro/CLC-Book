/**
 * "Cite a source": which one and where in it, and then the footnote is where the cursor was. Or
 * more than one, in the same footnote.
 */

import type { Editor } from "@tiptap/core";
import { useState } from "react";
import { locatorWords } from "../../attached/words";
import { useSources } from "../../sources/SourcesProvider";
import { titleOf } from "../../sources/words";
import { Dialog } from "../../ui/Dialog";
import { addParts, insertFootnote } from "./commands";
import { FULL, noteIn } from "./NotePanel";
import { MOST_PARTS } from "./shape";
import { SourcePicker, type Picked } from "./SourcePicker";

/** The place cannot be known any more, so nothing is put anywhere. */
const ELSEWHERE =
  "This text was opened in another place, or again here, so the footnote was not put in. Press Cancel, and Continue here if that is shown. Then put the cursor where it goes, and cite again. What you chose comes first in the list.";
const NOT_THERE =
  "This footnote is not in the text any more, so nothing was added. Press Cancel, and cite again.";

interface Props {
  editor: Editor;
  editable: boolean;
  /** The footnote that gets them, or null for a new one. */
  to: string | null;
  onClose: () => void;
}

export function CiteDialog({ editor, editable, to, onClose }: Props) {
  // The cursor stays in it while the dialog has the keys. One that is made later has another.
  const [begun] = useState(editor);
  const [old] = useState(() => noteIn(editor.state.doc, to));
  const [problem, setProblem] = useState<string | null>(null);
  /** Those that were chosen already. They are in the text only with the last one. */
  const [chosen, setChosen] = useState<readonly Picked[]>([]);
  const { sources } = useSources();

  const put = (picked: readonly Picked[]) => {
    if (editor !== begun || !editable || !editor.isEditable) {
      setProblem(ELSEWHERE);
      return;
    }
    const parts = picked.map((one) => ({
      ...{ type: "source" as const, prefix: "", suffix: "", ...one },
    }));
    if (to === null) {
      if (insertFootnote(editor, parts) === null) setProblem(FULL);
      else onClose();
    } else if (noteIn(editor.state.doc, to) === null) setProblem(NOT_THERE);
    else if (addParts(editor, to, parts)) onClose();
    else setProblem(FULL);
  };

  const before = old?.footnote?.parts.length ?? 0;
  const hasRoom = before + chosen.length + 1 < MOST_PARTS;
  const nameOf = ({ source_id, locator }: Picked) => {
    const source = sources?.find(({ id }) => id === source_id);
    const where = locatorWords(locator);
    const title = source === undefined ? "A source" : titleOf(source);
    return where === "" ? title : `${title}, ${where}`;
  };
  return (
    <Dialog
      title={old === null ? "Cite a source" : `Add to ${old.title.toLowerCase()}`}
      onClose={onClose}
    >
      {chosen.length > 0 && (
        <section className="cite-chosen" aria-label="Chosen for this footnote">
          <ol>
            {chosen.map((one, at) => (
              // The same source can be in it twice, and none of them is moved.
              <li key={`${at}-${one.source_id}`}>
                <span dir="auto">{nameOf(one)}</span>
                <button
                  type="button"
                  className="tool tool-words"
                  aria-label={`Take out ${nameOf(one)}`}
                  onClick={(event) => {
                    // The button goes, and the keys would be nowhere.
                    event.currentTarget
                      .closest("dialog")
                      ?.querySelector<HTMLElement>(".source-picker input, .source-making input")
                      ?.focus();
                    setProblem(null);
                    setChosen(chosen.toSpliced(at, 1));
                  }}
                >
                  Take out
                </button>
              </li>
            ))}
          </ol>
        </section>
      )}
      <SourcePicker
        done={to === null ? "Put the footnote in" : "Put it in the footnote"}
        problem={problem}
        onCancel={onClose}
        onMore={
          hasRoom
            ? (picked) => {
                setProblem(null);
                setChosen([...chosen, picked]);
              }
            : undefined
        }
        onEnough={
          chosen.length > 0
            ? () => {
                put(chosen);
              }
            : undefined
        }
        onDone={(picked) => {
          put([...chosen, picked]);
        }}
      />
    </Dialog>
  );
}
