/** The form of a source with its preview, and all that saving it needs. */

import { useMemo, type ReactNode } from "react";
import { EditorFrame } from "../forms/EditorFrame";
import { useDraft, type Keys } from "../forms/useDraft";
import { useEditor, type Way } from "../forms/useEditor";
import { messageFor, messages } from "../messages";
import { useMe } from "../session";
import { sourceDrafts, type Draft } from "./drafts";
import { canBeFound, contentOf, emptyForm, formOf, problemsOf, type Form } from "./form";
import { useFormatter } from "./formatter";
import { isNameField, kinds, labelIn } from "./kinds";
import { Preview } from "./Preview";
import { SourceForm } from "./SourceForm";
import { useSources } from "./SourcesProvider";
import type { Content, FieldName, Kind, Source } from "./types";
import { differences, isSame } from "./words";

export const way: Way<Source, Content, Form, Draft> = {
  store: sourceDrafts,
  draft: (source, begun) => ({ ...begun, source }),
  ...{ emptyForm, formOf, isSame, differences },
  contentOf: (form, source) => contentOf(form, source?.fields),
  isOpen: ({ removed }) => !removed,
  codes: { changed: "source_changed", removed: "source_removed" },
};

const askSomeone =
  "This source was removed, so it was not saved. What you typed is still here. Ask the person who runs the book to put it back.";

interface Props {
  /** Null for a new one. */
  source: Source | null;
  /** For a new one: the id of the source that is no longer there, whose unsaved words it takes. */
  insteadOf?: number;
  /** The key of the unsaved words to go on with, if there are any. */
  draft?: string | null;
  /** What a new one begins with if there is no draft. It is kept under this key from then on. */
  first?: ((key: string) => Form) | undefined;
  /** Told under which key what is typed is kept, and null when there is nothing unsaved. */
  onDraft?: (key: string | null) => void;
  onMade?: (source: Source) => void;
  /** Below the form and its preview. `isChanged` is whether something typed is not saved. */
  children?: (isChanged: boolean) => ReactNode;
}

/** A form for another source, on a page or in a dialog. `onMade` is told once it is saved. */
export function NewSource(
  props: Pick<Props, "insteadOf" | "draft" | "first" | "onDraft" | "onMade">,
) {
  return <SourceEditor source={null} {...props} />;
}

/** The source for which what is typed is kept, or null for one that never was there. */
const idOf = ({ source, insteadOf }: Props) => source?.id ?? insteadOf ?? null;

export function SourceEditor(props: Props) {
  const { user_key } = useMe();
  const { source, draft = null, first } = props;
  const keptFor = idOf(props);
  const found = useDraft({
    ...{ user: user_key, store: sourceDrafts, lock: "source", wanted: draft },
    isIts: (draft) => draft.source === keptFor,
    isNew: keptFor === null,
    first:
      first === undefined
        ? undefined
        : (key) => ({
            ...{ key, source: keptFor, form: first(key), revision: null, at: Date.now() },
          }),
  });
  if (found === null)
    return (
      <p className="loading" role="status">
        Opening the source
      </p>
    );
  return (
    <Editor
      {...props}
      {...{ source, keptFor }}
      begun={found.draft}
      isElsewhere={found.elsewhere.length > 0}
      keys={found.keys}
    />
  );
}

interface EditorProps extends Props {
  keptFor: number | null;
  begun: Draft | null;
  /** Whether another window has unsaved words for the same. */
  isElsewhere: boolean;
  keys: Keys;
}

function Editor(props: EditorProps) {
  const { source, keptFor, begun, isElsewhere, keys, onDraft, onMade, children } = props;
  const { role } = useMe();
  const { edition, make, save, reload } = useSources();
  const { formatter, tryAgain } = useFormatter(edition);
  const editor = useEditor({
    ...{ way, keptFor, begun, keys, onDraft, onMade },
    one: source,
    server: { make, save, reload },
    toMend: (content, { kind }) =>
      inOrder(kind, problemsOf(content))[0] ?? (canBeFound(content) ? null : firstToFind(kind)),
  });
  const { form, content, error, tried, wrong, isChanged } = editor;
  const problems = useMemo(
    () => (tried ? problemsOf(content) : new Map<string, string>()),
    [tried, content],
  );

  const [toMend] = inOrder(form.kind, problems);
  const isLost = tried && !canBeFound(content);
  let alarm: string | null = null;
  if (error === "source_removed" && role !== "admin") alarm = askSomeone;
  else if (error !== null) alarm = messageFor(error);
  else if (toMend !== undefined) {
    const label = toMend === "note" ? "Notes to yourself" : labelIn(form.kind, toMend);
    alarm = `“${label}” needs a look before this can be saved.`;
  } else if (isLost) alarm = messages.bad_source;
  return (
    <EditorFrame
      {...{ editor, isElsewhere, alarm }}
      // The wrong field says aloud itself what is wrong with it.
      isCalm={alarm === null || (error === null && toMend !== undefined)}
      changed="This source was changed in another place"
      beside={<Preview editable {...{ content, formatter, tryAgain }} />}
      below={children?.(isChanged)}
    >
      <SourceForm {...{ form, content, problems, wrong }} onChange={editor.change} />
    </EditorFrame>
  );
}

/** The wrong fields, from the top of the form to its end. */
function inOrder(kind: Kind, problems: ReadonlyMap<string, string>): (FieldName | "note")[] {
  const { fields, more } = kinds[kind];
  const order: string[] = [...fields, ...more].map(({ field }) => field);
  const place = (field: string) =>
    field === "note" ? Infinity : order.includes(field) ? order.indexOf(field) : order.length;
  return ([...problems.keys()] as (FieldName | "note")[]).sort((a, b) =>
    place(a) === place(b) ? 0 : place(a) - place(b),
  );
}

/** Where to begin when there is nothing yet to find the source by. */
function firstToFind(kind: Kind): FieldName {
  const fields = kinds[kind].fields.map(({ field }) => field);
  return fields.find((field) => field === "title") ?? fields.find(isNameField) ?? "title";
}
