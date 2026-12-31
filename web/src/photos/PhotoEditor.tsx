/** The form of a photo beside it, and all that saving it needs. */

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { EditorFrame } from "../forms/EditorFrame";
import { useDraft, type Keys } from "../forms/useDraft";
import { useEditor, type Way } from "../forms/useEditor";
import { messageFor } from "../messages";
import { useMe } from "../session";
import { photoDrafts, type Draft } from "./drafts";
import {
  contentOf,
  differences,
  emptyForm,
  formOf,
  isSame,
  labels,
  problemsOf,
  type FieldName,
  type Form,
} from "./form";
import { PhotoForm } from "./PhotoForm";
import { useNames } from "./Picks";
import { usePhotos, useSavingNow } from "./PhotosProvider";
import { useTakenBack } from "./useTakenBack";
import type { Content, Photo } from "./types";

export const way: Way<Photo, Content, Form, Draft> = {
  store: photoDrafts,
  draft: (photo, begun) => ({ ...begun, photo }),
  ...{ emptyForm, formOf, contentOf, isSame, differences },
  isOpen: ({ removed }) => !removed,
  codes: { changed: "photo_changed", removed: "photo_removed" },
};
export const changedElsewhere = "This photo was changed in another place";

interface Props {
  photo: Photo;
  /** Asks for this one again. */
  reload: () => Promise<Photo | null>;
  /** The key of the unsaved words to go on with, if there are any. */
  draft: string | null;
  /** Told under which key what is typed is kept, and null when there is nothing unsaved. */
  onDraft: (key: string | null) => void;
  /** The photo itself. */
  picture: ReactNode;
  /** Below the form. `isChanged` is whether something typed is not saved. */
  children: (isChanged: boolean) => ReactNode;
}

/** The unsaved words for this photo, once it is known that no other window has them. */
export function usePhotoDraft(photo: number, wanted: string | null) {
  const { user_key } = useMe();
  return useDraft({
    ...{ user: user_key, store: photoDrafts, lock: "photo", wanted, isNew: false },
    isIts: (draft: Draft) => draft.photo === photo,
  });
}

/** All that a form for a photo needs, on its page and where captions are written. */
export function usePhotoEditor(
  given: Pick<Props, "photo" | "reload"> & {
    begun: Draft | null;
    keys: Keys;
    onDraft?: Props["onDraft"];
  },
) {
  const { photo, reload, begun, keys, onDraft } = given;
  const { save } = usePhotos(false);
  const nameOf = useNames();
  const editor = useEditor({
    ...{ way, keptFor: photo.id, begun, keys, onDraft, onMade: undefined },
    one: photo,
    server: {
      make: () => Promise.reject(new Error("a photo is made of a file")),
      save,
      reload: async () => {
        const now = await reload();
        return now && [now];
      },
    },
    toMend: (_, form) => [...problemsOf(form).keys()][0] ?? null,
  });
  const { form, content, choice, error, tried } = editor;
  const problems = useMemo(
    () => (tried ? problemsOf(form) : new Map<FieldName, string>()),
    [tried, form],
  );
  const [toMend] = problems.keys();
  let alarm: string | null = null;
  if (error !== null) alarm = messageFor(error);
  else if (toMend !== undefined)
    alarm = `“${labels[toMend]}” needs a look before this can be saved.`;
  return {
    ...{ problems, alarm },
    editor: {
      ...editor,
      choice: choice && { ...choice, differences: differences(content, photo, nameOf) },
    },
  };
}

export function PhotoEditor(props: Props) {
  const { photo } = props;
  const { saving } = usePhotos(false);
  // A caption that is on its way from where they are written.
  const its = useSavingNow().find((one) => one.photo === photo.id);
  const isUnread = its !== undefined && its.form === null && its.is !== "wrong";
  const isWaiting = its !== undefined && its.form === null;
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (!isWaiting || asked) return;
    setAsked(true);
    saving.asDraft(photo.id);
  }, [isWaiting, asked, saving, photo.id]);
  if (isUnread || (isWaiting && !asked)) return opening;
  return <Here {...props} />;
}

const opening = (
  <p className="loading" role="status">
    Opening it
  </p>
);

function Here(props: Props) {
  return useTakenBack(props.photo.id) === null ? opening : <WithDraft {...props} />;
}

function WithDraft(props: Props) {
  const { photo, draft } = props;
  const found = usePhotoDraft(photo.id, draft);
  if (found === null) return opening;
  const { elsewhere, keys } = found;
  return <Editor {...props} begun={found.draft} isElsewhere={elsewhere.length > 0} keys={keys} />;
}

function Editor(props: Props & { begun: Draft | null; isElsewhere: boolean; keys: Keys }) {
  const { isElsewhere, picture, children } = props;
  const { editor, alarm, problems } = usePhotoEditor(props);
  return (
    <EditorFrame
      {...{ editor, isElsewhere, alarm }}
      isCalm={editor.error === null} // the wrong field says aloud itself what is wrong with it
      changed={changedElsewhere}
      before={picture}
      below={children(editor.isChanged)}
    >
      <PhotoForm form={editor.form} problems={problems} onChange={editor.change} />
    </EditorFrame>
  );
}
