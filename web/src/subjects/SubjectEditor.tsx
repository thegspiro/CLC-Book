/** The form of a person, a place, or a thing, and all that saving it needs. */

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { EditorFrame } from "../forms/EditorFrame";
import { useDraft } from "../forms/useDraft";
import { useEditor, type Way } from "../forms/useEditor";
import { messageFor } from "../messages";
import { useMe } from "../session";
import { Dialog } from "../ui/Dialog";
import { SourcePicker } from "../writing/notes/SourcePicker";
import { subjectDrafts, type Draft } from "./drafts";
import { completed, contentOf, emptyForm, formOf, labelOf, problemsOf, type Form } from "./form";
import { isListed } from "./search";
import { SubjectForm } from "./SubjectForm";
import { useSubjects } from "./SubjectsProvider";
import type { Content, Subject } from "./types";
import { useSourceNames } from "./useSourceNames";
import { differences, isSame } from "./words";

export const way: Way<Subject, Content, Form, Draft> = {
  store: subjectDrafts,
  draft: (subject, begun) => ({ ...begun, subject }),
  ...{ emptyForm, formOf, contentOf, isSame, differences },
  isOpen: isListed,
  codes: { changed: "subject_changed", removed: "subject_removed" },
};

const askSomeone =
  "This was removed or merged into another, so it was not saved. What you typed is still here. Ask the person who runs the book to put it back.";

interface Props {
  /** Null for a new one. */
  subject: Subject | null;
  /** For a new one: the id of the one that is no longer there, whose unsaved words it takes. */
  insteadOf?: number;
  /** The key of the unsaved words to go on with, if there are any. */
  draft?: string | null;
  /** Told under which key what is typed is kept, and null when there is nothing unsaved. */
  onDraft?: (key: string | null) => void;
  onMade?: (subject: Subject) => void;
  /** Below the form. `isChanged` is whether something typed is not saved. */
  children?: (isChanged: boolean) => ReactNode;
}

export function SubjectEditor(props: Props) {
  const { user_key } = useMe();
  const { subject, insteadOf, draft = null } = props;
  const keptFor = subject?.id ?? insteadOf ?? null;
  const { found, own } = useDraft({
    ...{ user: user_key, store: subjectDrafts, lock: "subject", wanted: draft },
    isIts: (draft) => draft.subject === keptFor,
    isNew: keptFor === null,
  });
  if (found === null)
    return (
      <p className="loading" role="status">
        Opening it
      </p>
    );
  return (
    <Editor
      {...{ ...props, keptFor }}
      begun={found.draft && { ...found.draft, form: completed(found.draft.form, subject) }}
      isElsewhere={found.elsewhere.length > 0}
      own={(key) => {
        own.current(key);
      }}
    />
  );
}

interface EditorProps extends Props {
  /** The id for which what is typed is kept, or null for one that never was there. */
  keptFor: number | null;
  begun: Draft | null;
  /** Whether another window has unsaved words for the same. */
  isElsewhere: boolean;
  own: (key: string) => void;
}

function Editor(props: EditorProps) {
  const { subject, keptFor, begun, isElsewhere, own, onDraft, onMade, children } = props;
  const { role } = useMe();
  const { add, save, reload } = useSubjects(false);
  const editor = useEditor({
    ...{ way, keptFor, begun, own, onDraft, onMade },
    one: subject,
    server: { make: add, save, reload },
    toMend: (_, form) => [...problemsOf(form).keys()][0] ?? null,
  });
  const { form, content, choice, error, tried, isChanged } = editor;
  const nameOf = useSourceNames([content, subject]);
  /** The fact whose source is being chosen. */
  const [asks, setAsks] = useState<string | null>(null);
  // Then the pages are next. The button that asked for the source is gone.
  const [named, setNamed] = useState<{ fact: string } | null>(null);
  useEffect(() => {
    if (named === null) return;
    document.querySelector<HTMLElement>(`[data-field="fact-${named.fact}-pages"]`)?.focus();
  }, [named]);
  const problems = useMemo(
    () => (tried ? problemsOf(form) : new Map<string, string>()),
    [tried, form],
  );
  const [toMend] = problems.keys();
  let alarm: string | null = null;
  if (error === "subject_removed" && role !== "admin") alarm = askSomeone;
  else if (error !== null) alarm = messageFor(error);
  else if (toMend !== undefined)
    alarm = `“${labelOf(toMend, form.kind)}” needs a look before this can be saved.`;
  const frame = (
    <EditorFrame
      {...{ isElsewhere, alarm }}
      editor={{
        ...editor,
        choice: choice &&
          subject && { ...choice, differences: differences(content, subject, nameOf) },
      }}
      isCalm={error === null} // the wrong field says aloud itself what is wrong with it
      changed="This was changed in another place"
      below={children?.(isChanged)}
    >
      <SubjectForm {...{ form, problems }} onChange={editor.change} onSource={setAsks} />
    </EditorFrame>
  );
  // Not in the form, as it has one of its own.
  return (
    <>
      {frame}
      {asks !== null && (
        <Dialog
          title="Which source says so?"
          onClose={() => {
            setAsks(null);
          }}
        >
          <SourcePicker
            onDone={({ source_id }) => {
              const facts = form.facts.map((one) =>
                one.id !== asks
                  ? one
                  : // The pages are those of the source that was there.
                    { ...one, source_id, pages: one.source_id === source_id ? one.pages : "" },
              );
              setAsks(null);
              setNamed({ fact: asks });
              editor.change({ ...form, facts });
            }}
            onCancel={() => {
              setAsks(null);
            }}
          />
        </Dialog>
      )}
    </>
  );
}
