/** The form of a source, for one that was found in the file. */

import { useEffect, useMemo, useRef, useState } from "react";
import { messages } from "../messages";
import { useMe, useSession } from "../session";
import { canBeFound, contentOf, formOf, problemsOf, type Form } from "../sources/form";
import { labelIn } from "../sources/kinds";
import { Preview } from "../sources/Preview";
import { SourceForm } from "../sources/SourceForm";
import type { Content, FieldName } from "../sources/types";
import { isSame } from "../sources/words";
import { recall, remember } from "../stored";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import type { SeenWork } from "./book";
import type { Desk } from "./desk";
import type { Answer } from "./types";

const KEPT = "import.form";
interface Kept {
  id: number;
  /** By the key of the source. */
  forms: Record<string, Form>;
}
const keptOf = (user: string, id: number): Record<string, Form> => {
  const kept = recall(KEPT, user) as Kept | null;
  return kept?.id === id ? kept.forms : {};
};
/** The keys of the sources with something typed that was not saved. */
export const typedFor = (user: string, id: number) => Object.keys(keptOf(user, id));
function keep(user: string, id: number, key: string, form: Form | null): void {
  const others = Object.entries(keptOf(user, id)).filter(([one]) => one !== key);
  const forms = Object.fromEntries(form === null ? others : [...others, [key, form] as const]);
  const kept: Kept = { id, forms };
  remember(KEPT, user, Object.keys(forms).length === 0 ? null : kept);
}

export function WorkForm(props: {
  desk: Desk;
  seen: SeenWork;
  onDone: (answer: Answer) => void;
  onClose: () => void;
}) {
  const { desk, seen, onDone, onClose } = props;
  const { user_key } = useMe();
  const { hold } = useSession();
  const { key, work } = seen;
  const { importId } = desk;
  const [start] = useState(() => ({ form: formOf(seen.content), content: seen.content }));
  // What was typed before and not saved, as after a reload.
  const [kept] = useState(() => keptOf(user_key, importId)[key] ?? null);
  const [form, setForm] = useState(kept ?? start.form);
  const content = useMemo(() => contentOf(form, start.content.fields), [form, start]);
  const isChanged = !isSame(content, contentOf(start.form, start.content.fields));
  const [tried, setTried] = useState(false);
  const [wrong, setWrong] = useState<{ field: string } | null>(null);
  const box = useRef<HTMLFormElement>(null);
  const problems = useMemo(
    () => (tried ? problemsOf(content) : new Map<string, string>()),
    [tried, content],
  );
  const dirty = useRef(isChanged);
  useEffect(() => {
    dirty.current = isChanged;
  });
  useEffect(() => hold(() => dirty.current, { byHand: true, asksItself: true }), [hold]);
  useEffect(() => {
    if (wrong === null) return;
    const place = box.current?.querySelector<HTMLElement>(`[data-field="${wrong.field}"]`);
    const isField = place?.matches("input, textarea, button");
    (isField ? place : place?.querySelector<HTMLElement>("input"))?.focus();
  }, [wrong]);
  const forget = () => {
    keep(user_key, importId, key, null);
  };
  const save = () => {
    setTried(true);
    const [first] = problemsOf(content).keys();
    if (first !== undefined || !canBeFound(content)) {
      setWrong({ field: first ?? "title" });
      return;
    }
    forget();
    const { kind, fields } = content;
    onDone({ kind: "work", item: key, value: { kind, fields } });
  };
  const [toMend] = problems.keys();
  const alarm =
    toMend !== undefined
      ? `“${labelIn(form.kind, toMend as FieldName)}” needs a look before this can be saved.`
      : tried && !canBeFound(content)
        ? messages.bad_source
        : null;
  const shown: Content = { ...content, always_listed: seen.content.always_listed };
  return (
    <Dialog title="Change this source" onClose={onClose}>
      {seen.isInLibrary && (
        <p>
          This one is in your sources already. If you change it here, a new source is made, and the
          other stays as it is. To correct the one you have, open it under Sources once the book is
          in.
        </p>
      )}
      <p className="quiet" dir="auto">{`As you typed it: ${work.words}`}</p>
      {kept !== null && <p role="status">What you typed here before is still here.</p>}
      <form
        ref={box}
        className="import-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
        onKeyDown={(event) => {
          // In a form of many fields it is pressed to get to the next one, not to be done.
          if (event.key === "Enter" && event.target instanceof HTMLInputElement)
            event.preventDefault();
        }}
      >
        <div className="source-columns">
          <div className="source-form">
            <SourceForm
              {...{ form, content, problems, wrong }}
              isBare
              onChange={(next) => {
                setForm(next);
                const now = contentOf(next, start.content.fields);
                const isAsItWas = isSame(now, contentOf(start.form, start.content.fields));
                keep(user_key, importId, key, isAsItWas ? null : next);
              }}
            />
          </div>
          <Preview
            content={shown}
            formatter={desk.formatter}
            tryAgain={desk.tryAgain}
            editable={false}
          />
        </div>
        <div className="import-form-end">
          {alarm !== null && (
            <p role="alert" className="field-error">
              {alarm}
            </p>
          )}
          <div className="actions">
            <Button
              onClick={() => {
                forget();
                onClose();
              }}
            >
              {isChanged ? "Discard changes" : "Cancel"}
            </Button>
            <Button kind="main" type="submit">
              Save
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}
