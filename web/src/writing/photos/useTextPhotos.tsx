/**
 * The photos on the page for writing: choosing one, the details of the one that is selected, and
 * what is said of it.
 */

import type { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { onlyOneClick, untilEnterIsUp } from "../../held";
import type { Short } from "../../photos/types";
import type { Place } from "../reading";
import { canMove, changePhoto, insertPhoto, movePhoto, removePhoto } from "./commands";
import type { AllFacts, KnownPhoto } from "./facts";
import { photoName, sayOf } from "./look";
import { PhotoDialog } from "./PhotoDialog";
import { PhotoPanel } from "./PhotoPanel";
import { PHOTO, type PhotoAttrs } from "./shape";
import { useKnown } from "./useShownPhotos";

export const NOT_PASTED =
  "A picture from elsewhere cannot be put into the text. Add it to your photos first, and then put it in with Photo.";

const ELSEWHERE =
  "This text was opened in another place, or again here, so no photo was put in. Press Cancel, and Continue here if that is shown. Then choose the photo again.";

/** As much as the list has of it, for its room. Its caption is read whole in a moment. */
const knownFrom = ({ words, file, ...one }: Short): KnownPhoto => ({
  caption: words === "" ? [] : [{ type: "text", text: words }],
  ...{ credit: one.credit, width: one.width, height: one.height },
  ...{ state: one.state, removed: one.removed, file },
});

interface About {
  facts: AllFacts;
  editor: Editor | null;
  editable: boolean;
  /** The text as the page tells of it now. */
  text: Node | null;
  place: Place;
  /** Something was changed that the page is to show at once. */
  onChanged: () => void;
  /** The photo is out of the text, and the keys are to go there. */
  onRemoved: () => void;
  /** A photo was chosen, or none is to be, and the keys are to go to the text. */
  onLeave: () => void;
  /** Files were dropped on the page that nothing on it takes. */
  onFiles: () => void;
}

const photoWith = (text: Node | null, id: string | null): Node | null =>
  (id !== null && text?.children.find((one) => one.type.name === PHOTO && one.attrs.id === id)) ||
  null;

const LINE_LENGTH = 40;
function placeWords(doc: Node, id: string): string {
  const { children } = doc;
  const index = children.findIndex((one) => one.type.name === PHOTO && one.attrs.id === id);
  if (index <= 0) return "It is at the beginning now.";
  const before = children[index - 1];
  const words = before?.textContent.trim() ?? "";
  if (words !== "")
    return `It is below “${words.slice(0, LINE_LENGTH)}${words.length > LINE_LENGTH ? "…" : ""}” now.`;
  if (before?.type.name === PHOTO) return "It is below another photo now.";
  return before?.type.name === "sceneBreak"
    ? "It is below a scene break now."
    : "It is below an empty line now.";
}

export function useTextPhotos(about: About) {
  const { facts, editor, editable, text, place, onChanged, onRemoved, onLeave } = about;
  /** The text for which a photo is being chosen. */
  const [begun, setBegun] = useState<Editor | null>(null);
  const isChoosing = begun !== null;
  const here = photoWith(text, place.photo)?.attrs as PhotoAttrs | undefined;
  const known = useKnown(facts, here?.photo_id ?? null);
  const latest = useRef(about);
  useLayoutEffect(() => {
    latest.current = about;
  });
  useEffect(() => {
    if (isChoosing) return; // then they are added to the photos
    // A file that is dropped where nothing takes it would open in the place of the page.
    const onDrag = (event: DragEvent) => {
      if (event.defaultPrevented || event.dataTransfer?.types.includes("Files") !== true) return;
      event.preventDefault();
      if (event.type === "drop") latest.current.onFiles();
    };
    window.addEventListener("dragover", onDrag);
    window.addEventListener("drop", onDrag);
    return () => {
      window.removeEventListener("dragover", onDrag);
      window.removeEventListener("drop", onDrag);
    };
  }, [isChoosing]);
  useEffect(() => {
    const look = () => {
      if (document.visibilityState === "visible") facts.refresh();
    };
    window.addEventListener("online", look);
    document.addEventListener("visibilitychange", look);
    return () => {
      window.removeEventListener("online", look);
      document.removeEventListener("visibilitychange", look);
    };
  }, [facts]);

  const panel: ReactNode = here !== undefined && editor !== null && text !== null && (
    <PhotoPanel
      key={here.id}
      {...{ attrs: here, known, editable }}
      canMove={{
        up: canMove({ doc: text }, here.id, -1),
        down: canMove({ doc: text }, here.id, 1),
      }}
      onChange={(id, to, visit) => {
        const isDone = editor.isEditable && changePhoto(editor, id, to, visit);
        if (visit === undefined) onChanged();
        return isDone;
      }}
      onMove={(id, by) => {
        if (editor.isEditable) movePhoto(editor, id, by);
        onChanged();
        return placeWords(editor.state.doc, id);
      }}
      onRemove={(id) => {
        if (editor.isEditable) removePhoto(editor, id);
        onChanged();
        onRemoved();
      }}
    />
  );

  const close = () => {
    onlyOneClick();
    untilEnterIsUp();
    flushSync(() => {
      setBegun(null);
    });
    onLeave();
  };
  const dialog: ReactNode = begun !== null && (
    <PhotoDialog
      onClose={close}
      onPick={(photo) => {
        if (begun !== editor || begun.isDestroyed || !begun.isEditable) return ELSEWHERE;
        if (facts.of(photo.id) === null) facts.put(photo.id, knownFrom(photo));
        // The text has the keys again before, or the browser would put its old selection back.
        close();
        insertPhoto(begun, photo.id);
        void facts.read([photo.id]);
        onChanged();
        return null;
      }}
    />
  );

  const credit =
    known === null || known === "none" || known.credit === "" ? "" : `. ${known.credit}`;
  return {
    begin: () => {
      if (editor !== null && editable) setBegun(editor);
    },
    dialog,
    /** False if none is selected. */
    panel,
    /** What a screen reader hears when one is selected. */
    said:
      here === undefined ? "" : `${photoName(here, known)}${credit}. ${sayOf(known) ?? ""}`.trim(),
  };
}
