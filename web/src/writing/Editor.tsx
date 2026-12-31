import type { Editor as TextEditor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { useLayoutEffect, useRef } from "react";
import { askedIn } from "./asked";
import { makeEditor } from "./makeEditor";
import type { Missing } from "./markLook";
import { placeAt, type Place } from "./reading";
import type { PhotoFacts } from "./photos/facts";
import type { Doc } from "./types";

interface Props {
  /** The text to begin with. Another one later changes nothing: give it another key. */
  text: Doc;
  editable: boolean;
  label: string;
  /** What the library says of its photos. Another one later changes nothing. */
  photos: PhotoFacts;
  /** After every change. The text itself is never changed afterwards, so it can be kept. */
  onChange: (text: Node) => void;
  /** Where the cursor is, and which mark or note there was asked for last. */
  onPlace: (place: Place, asked: string | null) => void;
  /** Private marks were pressed: on their label, or on the box of a place to come back to. */
  onMarks: (ids: string[]) => void;
  /** A footnote, or a source that is needed, was pressed. */
  onNote: (id: string) => void;
  /** A photo was pressed, and is selected. */
  onPhoto?: () => void;
  /** Something was pasted with private notes or tags that are not known here, or with pictures. */
  onNotesMissing: (what: Missing) => void;
  /** The editor itself, for the toolbar, and null when it goes. */
  onReady: (editor: TextEditor | null) => void;
}

/** What covers the page at the top and bottom, in pixels, and a line or two more. */
const margin = () => {
  const isWide = window.matchMedia("(width >= 48rem)").matches;
  return {
    get top() {
      const { style } = document.documentElement;
      const high = (name: string) => parseFloat(style.getPropertyValue(name)) || 0;
      return (isWide ? 170 : 100) + high("--notice") + high("--suggesting");
    },
    bottom: isWide ? 90 : 110,
  };
};

/** The page to write on. */
export function Editor(props: Props) {
  const host = useRef<HTMLDivElement>(null);
  const made = useRef<TextEditor>(null);
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });
  useLayoutEffect(() => {
    const element = host.current;
    if (element === null) return;
    const { text, editable, label, photos, onReady } = latest.current;
    const attributes = { class: "text", "aria-label": label };
    const editor = makeEditor({
      ...{ element, text, editable, attributes, photos, margin: margin() },
    });
    let place = "";
    const tellPlace = () => {
      const now = placeAt(editor.state.doc, editor.state.selection);
      const asked = askedIn(editor.state);
      const all = JSON.stringify([now, asked]);
      if (all === place) return;
      place = all;
      latest.current.onPlace(now, asked);
    };
    editor.on("transaction", ({ transaction, appendedTransactions }) => {
      const changed = [transaction, ...appendedTransactions].some((one) => one.docChanged);
      if (changed) latest.current.onChange(editor.state.doc);
      tellPlace();
    });
    const onClick = ({ target }: MouseEvent) => {
      const at = target instanceof Element ? target.closest<HTMLElement>("[data-marks]") : null;
      if (at !== null) latest.current.onMarks((at.dataset.marks ?? "").split(" "));
      const note = target instanceof Element ? target.closest<HTMLElement>("[data-note-id]") : null;
      if (note !== null) latest.current.onNote(note.dataset.noteId ?? "");
      if (target instanceof Element && target.closest("figure.text-photo") !== null)
        latest.current.onPhoto?.();
    };
    const onMissing = (event: Event) => {
      latest.current.onNotesMissing((event as CustomEvent<Missing>).detail);
    };
    element.addEventListener("click", onClick);
    element.addEventListener("notesmissing", onMissing);
    made.current = editor;
    onReady(editor);
    tellPlace();
    return () => {
      element.removeEventListener("click", onClick);
      element.removeEventListener("notesmissing", onMissing);
      made.current = null;
      onReady(null);
      editor.destroy();
    };
  }, []);
  const { editable, label } = props;
  useLayoutEffect(() => {
    const editor = made.current;
    if (editor === null) return;
    if (editor.options.editable !== editable) editor.setEditable(editable, false);
    editor.view.dom.setAttribute("aria-label", label);
    if (editable) editor.view.dom.removeAttribute("aria-readonly");
    else {
      editor.view.dom.setAttribute("aria-readonly", "true");
      editor.view.dom.tabIndex = -1; // to read on in it, after what was over it
    }
  }, [editable, label]);
  return <div ref={host} className="text-host" />;
}
