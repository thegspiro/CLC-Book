/** The form of a source with its preview, and all that saving it needs. */

import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useAction } from "../action";
import { ApiError } from "../api";
import { messageFor, messages } from "../messages";
import { codeOf, isEnded, useMe, useSession } from "../session";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
import { dropDraft, isOnlyHere, keepDraft, newKey, type Draft } from "./drafts";
import { canBeFound, contentOf, emptyForm, formOf, problemsOf, type Form } from "./form";
import { useFormatter } from "./formatter";
import { isNameField, kinds, labelIn } from "./kinds";
import { Preview } from "./Preview";
import { SourceForm } from "./SourceForm";
import { useSources } from "./SourcesProvider";
import type { Content, FieldName, Kind, Source } from "./types";
import { useDraft } from "./useDraft";
import { differences, isSame } from "./words";

interface Typed extends Draft {
  /** Whether it was no other than what is saved, so that a newer one may take its place. */
  same: boolean;
}

const draftOf = ({ key, source, form, revision, at }: Draft): Draft => ({
  ...{ key, source, form, revision, at },
});
const nothing = contentOf(emptyForm());
/** What is saved, as the form would save it again. */
const asSaved = (source: Source) => contentOf(formOf(source), source.fields);
const isCode = (error: unknown, code: string) => error instanceof ApiError && error.code === code;

const nothingNew = "There is nothing new to save.";
const askSomeone =
  "This source was removed, so it was not saved. What you typed is still here. Ask the person who runs the book to put it back.";

interface Props {
  /** Null for a new one. */
  source: Source | null;
  /** For a new one: the id of the source that is no longer there, whose unsaved words it takes. */
  insteadOf?: number;
  /** The key of the unsaved words to go on with, if there are any. */
  draft?: string | null;
  /** Told under which key what is typed is kept, and null when there is nothing unsaved. */
  onDraft?: (key: string | null) => void;
  onMade?: (source: Source) => void;
  /** Below the form and its preview. `isChanged` is whether something typed is not saved. */
  children?: (isChanged: boolean) => ReactNode;
}

/** A form for another source, on a page or in a dialog. `onMade` is told once it is saved. */
export function NewSource(props: Pick<Props, "insteadOf" | "draft" | "onDraft" | "onMade">) {
  return <SourceEditor source={null} {...props} />;
}

/** The source for which what is typed is kept, or null for one that never was there. */
const idOf = ({ source, insteadOf }: Props) => source?.id ?? insteadOf ?? null;

export function SourceEditor(props: Props) {
  const { user_key } = useMe();
  const { found, own } = useDraft(user_key, idOf(props), props.draft ?? null);
  if (found === null)
    return (
      <p className="loading" role="status">
        Opening the source
      </p>
    );
  return (
    <Editor
      {...props}
      begun={found.draft}
      isElsewhere={found.elsewhere.length > 0}
      own={(key) => {
        own.current(key);
      }}
    />
  );
}

interface EditorProps extends Props {
  begun: Draft | null;
  /** Whether another window has unsaved words for the same. */
  isElsewhere: boolean;
  own: (key: string) => void;
}

function Editor(props: EditorProps) {
  const { source, begun, isElsewhere, own, onDraft, onMade, children } = props;
  const { user_key, role } = useMe();
  const { state, hold } = useSession();
  const { edition, make, save, reload } = useSources();
  const { formatter, tryAgain } = useFormatter(edition);
  const { busy, error, run, clear } = useAction();
  const id = useId();
  const box = useRef<HTMLFormElement>(null);
  const bar = useSaveBar();

  const [kept, setTyped] = useState<Typed | null>(() => begun && { ...begun, same: false });
  const [isKept, setIsKept] = useState(true);
  const [thrown, setThrown] = useState<{ typed: Typed; words: string } | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const [wrong, setWrong] = useState<{ field: string } | null>(null);
  const [asks, setAsks] = useState(false);

  const saved = useMemo(
    () =>
      source === null
        ? { form: emptyForm(), content: nothing }
        : { form: formOf(source), content: asSaved(source) },
    [source],
  );
  // Nothing of it is typed, so what was saved in another place meanwhile is shown at once.
  const typed = kept?.same && kept.revision !== (source?.revision ?? null) ? null : kept;
  const form = typed?.form ?? saved.form;
  const content = useMemo(() => contentOf(form, source?.fields), [form, source]);
  const isChanged = typed !== null && !isSame(content, saved.content);
  const isBehind = isChanged && source !== null && typed.revision !== source.revision;
  const problems = useMemo(
    () => (tried ? problemsOf(content) : new Map<string, string>()),
    [tried, content],
  );

  const latest = useRef({ typed, isChanged });
  useLayoutEffect(() => {
    latest.current = { typed, isChanged };
  });
  // With words that are not saved the page stays when the session ends.
  useEffect(() => hold(() => latest.current.isChanged, { asksItself: true, byHand: true }), [hold]);

  // The key that the page knows of. At first it may know one that is gone, or none.
  const told = useRef<string | null | undefined>(undefined);
  const tell = (key: string | null) => {
    if (told.current === key) return;
    told.current = key;
    onDraft?.(key);
  };
  const tellFirst = useRef(() => {
    tell(begun?.key ?? null);
  });
  useEffect(() => {
    tellFirst.current();
  }, []);

  const put = (next: Typed | null) => {
    const before = latest.current.typed;
    latest.current.typed = next;
    setTyped(next);
    if (before !== null && before.key !== next?.key) dropDraft(user_key, before.key);
    if (next === null || next.same) {
      if (next !== null) dropDraft(user_key, next.key);
      setIsKept(true);
      tell(null);
    } else {
      own(next.key);
      setIsKept(keepDraft(user_key, draftOf(next)));
      tell(next.key);
    }
  };
  const change = (form: Form) => {
    clear();
    setThrown(null);
    setSaid(null);
    put({
      form,
      key: typed?.key ?? newKey(),
      source: idOf(props),
      revision: typed?.revision ?? source?.revision ?? null,
      at: Date.now(),
      same: isSame(contentOf(form, source?.fields), saved.content),
    });
  };
  const throwAway = (words: string) => {
    if (typed !== null) setThrown({ typed, words });
    clear();
    setSaid(null);
    setTried(false);
    put(null);
  };

  // What was typed is what is saved by now, as after a save of which the answer was lost.
  const isDone =
    !busy && source !== null && typed !== null && !typed.same && isSame(content, saved.content);
  const settle = useRef<() => void>(undefined);
  useEffect(() => {
    settle.current = () => {
      if (typed === null || source === null) return;
      put({ ...typed, revision: source.revision, same: true });
      clear();
    };
  });
  useEffect(() => {
    if (isDone) settle.current?.();
  }, [isDone]);

  const makeIt = async (sent: Typed): Promise<void> => {
    let made = await make(sent.key, content);
    let left: { form: Form; revision: number } | null = null;
    // An answer was lost before, and it was made then, as it was typed at that time.
    if (!isSame(asSaved(made), content)) {
      try {
        made = await save(made.id, 1, content);
      } catch (cause) {
        if (!isCode(cause, "source_changed") && !isCode(cause, "source_removed")) throw cause;
        left = { form: sent.form, revision: 1 };
      }
    }
    // Typed while it was on its way.
    const { typed } = latest.current;
    if (typed !== null && typed.form !== sent.form)
      left = { form: typed.form, revision: left?.revision ?? made.revision };
    if (left !== null)
      keepDraft(user_key, { ...left, key: newKey(), source: made.id, at: Date.now() });
    put(null);
    onMade?.(made);
  };

  const saveIt = async ({ id, revision }: Source, sent: Typed): Promise<void> => {
    let answer: Source;
    try {
      answer = await save(id, revision, content);
    } catch (cause) {
      // The page then shows what is typed as a new source, once it knows that this one is gone.
      if (isCode(cause, "not_found")) await reload();
      const isOther = isCode(cause, "source_changed");
      if (!isOther && !isCode(cause, "source_removed")) throw cause;
      const now = (await reload())?.find((one) => one.id === id);
      // Saved the last time already, when only the answer was lost.
      const isThere = now !== undefined && !now.removed && isSame(asSaved(now), content);
      if (!isThere) {
        setAsks(isOther);
        throw cause;
      }
      answer = now;
    }
    const now = latest.current.typed ?? sent;
    put({ ...now, revision: answer.revision, same: now.form === sent.form });
    setTried(false);
  };

  // Asked for, and not done because the session had ended.
  const waits = useRef(false);
  const send = (sent: Typed) =>
    run(async () => {
      waits.current = false;
      setThrown(null);
      setSaid(null);
      try {
        await (source === null ? makeIt(sent) : saveIt(source, sent));
      } catch (cause) {
        waits.current = isEnded(codeOf(cause));
        throw cause;
      }
    });

  useEffect(() => {
    if (wrong === null) return;
    const place = box.current?.querySelector<HTMLElement>(`[data-field="${wrong.field}"]`);
    const isField = place?.matches("input, textarea, button");
    (isField ? place : place?.querySelector<HTMLElement>("input"))?.focus();
  }, [wrong]);

  const submit = () => {
    if (busy) return;
    setTried(true);
    const [first] = inOrder(form.kind, problemsOf(content));
    if (first !== undefined || !canBeFound(content)) {
      setThrown(null);
      setSaid(null);
      setWrong({ field: first ?? firstToFind(form.kind) });
      return;
    }
    // What is saved may still be better in another form, such as a date that was kept as words.
    if (!isChanged && (source === null || isSame(content, source))) {
      setSaid(nothingNew);
      return;
    }
    if (isBehind) setAsks(true);
    else
      void send(
        typed ?? {
          ...{ form, key: newKey(), source: idOf(props) },
          ...{ revision: source?.revision ?? null, at: Date.now(), same: true },
        },
      );
  };

  const goOn = useRef<() => void>(undefined);
  useEffect(() => {
    goOn.current = () => {
      if (waits.current && !busy) submit();
    };
  });
  const isHere = state.status === "in" && state.expired === undefined;
  useEffect(() => {
    if (isHere) goOn.current?.();
  }, [isHere]);

  const [toMend] = inOrder(form.kind, problems);
  const isLost = tried && !canBeFound(content);
  let alarm: string | null = null;
  if (error === "source_removed" && role !== "admin") alarm = askSomeone;
  else if (error !== null) alarm = messageFor(error);
  else if (toMend !== undefined) {
    const label = toMend === "note" ? "Notes to yourself" : labelIn(form.kind, toMend);
    alarm = `“${label}” needs a look before this can be saved.`;
  } else if (isLost) alarm = messages.bad_source;
  // The wrong field says aloud itself what is wrong with it.
  const isCalm = alarm === null || (error === null && toMend !== undefined);
  const quiet = alarm === null ? (thrown?.words ?? said) : null;
  const only = !isKept || isOnlyHere(user_key);
  return (
    <div
      className="source-editor"
      onKeyDown={(event) => {
        if (event.key.toLowerCase() !== "s" || !(event.ctrlKey || event.metaKey)) return;
        event.preventDefault(); // or the browser would save the page as a file
        submit();
      }}
    >
      <div className="source-columns">
        <form
          ref={box}
          id={`${id}-form`}
          className="source-form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
          onKeyDown={(event) => {
            // In a form of many fields it is pressed to get to the next one, not to be done.
            if (event.key === "Enter" && event.target instanceof HTMLInputElement)
              event.preventDefault();
          }}
        >
          <SourceForm {...{ form, content, problems, wrong }} onChange={change} />
        </form>
        <Preview editable {...{ content, formatter, tryAgain }} />
      </div>
      {children?.(isChanged)}
      <div ref={bar} className="source-save-bar">
        {(alarm ?? quiet) !== null && (
          <p className="source-save-bar-words" role={isCalm ? "status" : "alert"}>
            {alarm !== null && <Icon name="attention" />}
            <span>{alarm ?? quiet}</span>
            {alarm === null && thrown !== null && (
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  put(thrown.typed);
                  setThrown(null);
                  box.current?.querySelector("select")?.focus(); // this button goes away
                }}
              >
                Bring mine back
              </button>
            )}
          </p>
        )}
        <div className="source-save-bar-line">
          <Button kind="main" type="submit" form={`${id}-form`} busy={busy}>
            Save
          </Button>
          {isChanged && !busy && (
            <Button
              onClick={() => {
                throwAway("Your changes are gone from the form.");
                box.current?.querySelector("select")?.focus(); // this button goes away
              }}
            >
              Discard changes
            </Button>
          )}
          <SaveWords
            {...{ busy, isChanged, isBehind, isElsewhere }}
            isNew={source === null}
            isKept={!only}
          />
        </div>
      </div>
      {asks && isBehind && (
        <Choose
          mine={content}
          other={source}
          onKeep={() => {
            setAsks(false);
            void send(typed);
          }}
          onTake={() => {
            setAsks(false);
            throwAway("This is what was saved in the other place.");
            box.current?.querySelector("select")?.focus();
          }}
          onClose={() => {
            setAsks(false);
          }}
        />
      )}
    </div>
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

/** Tells the page how high the bar is, so that nothing goes under it when it gets the focus. */
function useSaveBar() {
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = bar.current;
    if (element === null) return;
    const { style } = document.documentElement;
    const measure = () => {
      style.setProperty("--save-bar", `${element.offsetHeight}px`);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => {
      observer.disconnect();
      style.removeProperty("--save-bar");
    };
  }, []);
  return bar;
}

function SaveWords(props: {
  busy: boolean;
  isNew: boolean;
  isChanged: boolean;
  isBehind: boolean;
  isKept: boolean;
  isElsewhere: boolean;
}) {
  const { busy, isNew, isChanged, isBehind, isKept, isElsewhere } = props;
  const more = isBehind
    ? "It was changed in another place since"
    : isKept
      ? "What you typed is kept in this browser"
      : "This browser cannot keep it, so save before you leave";
  return (
    <span className="save-state" role="status">
      {busy ? (
        "Saving…"
      ) : isChanged ? (
        <span className="save-state-words">
          <span>Not saved yet</span>
          <span className="save-state-more">{more}</span>
        </span>
      ) : (
        <>
          {!isNew && <Icon name="check" />}
          <span className="save-state-words">
            {!isNew && <span>All changes saved</span>}
            {isElsewhere && (
              <span className="save-state-more">
                {isNew
                  ? "What you began is open in another window"
                  : "Another window has changes that are not saved yet"}
              </span>
            )}
          </span>
        </>
      )}
    </span>
  );
}

const orNothing = (words: string) => (words === "" ? <i>nothing</i> : words);

/** Two windows have changed the same source. Neither is lost before someone has chosen. */
function Choose(props: {
  mine: Content;
  other: Content;
  onKeep: () => void;
  onTake: () => void;
  onClose: () => void;
}) {
  const { mine, other, onKeep, onTake, onClose } = props;
  return (
    <Dialog title="This source was changed in another place" onClose={onClose}>
      <p>
        While you were typing, it was saved in another window or by someone else. Which is right?
      </p>
      <dl className="source-facts source-choose">
        {differences(mine, other).map(({ label, one, other }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd dir="auto">
              <span className="quiet">Yours:</span> {orNothing(one)}
            </dd>
            <dd dir="auto">
              <span className="quiet">The other:</span> {orNothing(other)}
            </dd>
          </div>
        ))}
      </dl>
      <div className="actions">
        <Button onClick={onTake}>Take the other</Button>
        <Button kind="main" data-focus="" onClick={onKeep}>
          Keep mine
        </Button>
      </div>
    </Dialog>
  );
}
