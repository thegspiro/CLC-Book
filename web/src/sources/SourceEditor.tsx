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
import { draftFor, isAsKept, isOnlyHere, keepDraft, newKey, type Draft, type Slot } from "./drafts";
import { canBeFound, contentOf, emptyForm, formOf, problemsOf, type Form } from "./form";
import { loadFormatting, useFormatting } from "./formatter";
import { Preview } from "./Preview";
import { SourceForm } from "./SourceForm";
import { useSources } from "./SourcesProvider";
import type { Content, Source } from "./types";
import { differences, isSame } from "./words";

/** How long a save waits for the formatter, which only has to read the dates. */
const DATES_WAIT_MS = 4_000;

interface Typed extends Draft {
  /** Whether it was no other than what is saved, so that a newer one may take its place. */
  same: boolean;
}

const draftOf = ({ form, revision, key }: Draft): Draft => ({ form, revision, key });
const nothing: Content = { ...contentOf(emptyForm()) };
const isCode = (error: unknown, code: string) => error instanceof ApiError && error.code === code;

interface Props {
  /** Null for a new one. */
  source: Source | null;
  onMade?: (source: Source) => void;
  /** Below the form and its preview. `isChanged` is whether something typed is not saved. */
  children?: (isChanged: boolean) => ReactNode;
}

/** A form for another source, on a page or in a dialog. `onMade` is told once it is saved. */
export function NewSource({ onMade }: { onMade: (source: Source) => void }) {
  return <SourceEditor source={null} onMade={onMade} />;
}

export function SourceEditor({ source, onMade, children }: Props) {
  const { user_key } = useMe();
  const { state, hold } = useSession();
  const { edition, make, save, reload } = useSources();
  const { formatting, tryAgain } = useFormatting(edition);
  const parseDate =
    formatting === null || formatting === "failed" ? undefined : formatting.parseDate;
  const { busy, error, run, clear } = useAction();
  const id = useId();
  const box = useRef<HTMLFormElement>(null);
  const slot: Slot = source?.id ?? "new";

  const [kept, setTyped] = useState<Typed | null>(() => {
    const draft = draftFor(user_key, slot);
    return draft && { ...draft, same: false };
  });
  const [isKept, setIsKept] = useState(true);
  const [thrown, setThrown] = useState<{ typed: Typed; words: string } | null>(null);
  const [tried, setTried] = useState(false);
  const [asks, setAsks] = useState(false);

  const saved = useMemo(() => {
    const form = source === null ? emptyForm() : formOf(source);
    return { form, content: source === null ? nothing : contentOf(form, source.fields) };
  }, [source]);
  // Nothing of it is typed, so what was saved in another place meanwhile is shown at once.
  const typed = kept?.same && kept.revision !== (source?.revision ?? null) ? null : kept;
  const form = typed?.form ?? saved.form;
  const content = useMemo(
    () => contentOf(form, source?.fields, parseDate),
    [form, source, parseDate],
  );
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
  // With words that are not saved the page stays when the session ends, and leaving it is asked about.
  useEffect(() => hold(() => latest.current.isChanged), [hold]);
  useEffect(() => {
    const askToStay = (event: BeforeUnloadEvent) => {
      const { typed, isChanged } = latest.current;
      if (isChanged && typed !== null && !isAsKept(user_key, slot, draftOf(typed)))
        event.preventDefault();
    };
    window.addEventListener("beforeunload", askToStay);
    return () => {
      window.removeEventListener("beforeunload", askToStay);
    };
  }, [user_key, slot]);

  const put = (next: Typed | null) => {
    latest.current.typed = next;
    setTyped(next);
    setIsKept(keepDraft(user_key, slot, next === null || next.same ? null : draftOf(next)));
  };
  const change = (form: Form) => {
    clear();
    setThrown(null);
    // Gone from here, it was saved in another window. What is typed now is another source.
    const isTaken = source === null && typed?.same === false && draftFor(user_key, slot) === null;
    put({
      form,
      revision: typed?.revision ?? source?.revision ?? null,
      key: typed === null || isTaken ? newKey() : typed.key,
      same: isSame(contentOf(form, source?.fields, parseDate), saved.content),
    });
  };
  const throwAway = (words: string) => {
    if (typed !== null) setThrown({ typed, words });
    clear();
    setTried(false);
    put(null);
  };

  /** With the dates read, if that is possible. */
  const toSend = async (): Promise<Content> => {
    if (parseDate !== undefined) return content;
    const read = await Promise.race([
      loadFormatting(edition).then(
        (loaded) => loaded.parseDate,
        () => undefined,
      ),
      new Promise<undefined>((resolve) => setTimeout(resolve, DATES_WAIT_MS, undefined)),
    ]);
    return contentOf(form, source?.fields, read);
  };

  const makeIt = async (sent: Typed): Promise<void> => {
    const content = await toSend();
    let made = await make(sent.key, content);
    let draft: Draft | null = null;
    // An answer was lost before, and it was made then, as it was typed at that time.
    if (!isSame(contentOf(formOf(made), made.fields), content)) {
      try {
        made = await save(made.id, 1, content);
      } catch (cause) {
        if (!isCode(cause, "source_changed") && !isCode(cause, "source_removed")) throw cause;
        draft = { ...draftOf(sent), revision: 1 };
      }
    }
    // Typed while it was on its way.
    const { typed } = latest.current;
    if (typed !== null && typed.form !== sent.form)
      draft = { ...draftOf(typed), revision: draft?.revision ?? made.revision };
    if (draft !== null) keepDraft(user_key, made.id, draft);
    put(null);
    onMade?.(made);
  };

  const saveIt = async ({ id, revision }: Source, sent: Typed): Promise<void> => {
    try {
      const answer = await save(id, revision, await toSend());
      const now = latest.current.typed ?? sent;
      put({ ...now, revision: answer.revision, same: now.form === sent.form });
      setTried(false);
    } catch (cause) {
      const isOther = isCode(cause, "source_changed");
      if (isOther || isCode(cause, "source_removed")) await reload();
      setAsks(isOther);
      throw cause;
    }
  };

  // Asked for, and not done because the session had ended.
  const waits = useRef(false);
  const send = (sent: Typed) =>
    run(async () => {
      waits.current = false;
      setThrown(null);
      try {
        await (source === null ? makeIt(sent) : saveIt(source, sent));
      } catch (cause) {
        waits.current = isEnded(codeOf(cause));
        throw cause;
      }
    });

  const submit = () => {
    if (busy) return;
    setTried(true);
    const [wrong] = problemsOf(content).keys();
    if (wrong !== undefined) {
      box.current?.querySelector<HTMLElement>(`[data-field="${wrong}"]`)?.focus();
      return;
    }
    if (!canBeFound(content)) {
      const first = box.current?.querySelector<HTMLElement>('[data-field="title"]');
      first?.focus();
      return;
    }
    if (typed === null || !isChanged) return;
    if (isBehind) setAsks(true);
    else void send(typed);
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

  const isLost = tried && !canBeFound(content);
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
          <SourceForm {...{ form, content, parseDate, problems }} onChange={change} />
        </form>
        <Preview editable {...{ content, formatting, tryAgain }} />
      </div>
      {children?.(isChanged)}
      <div className="save-bar">
        {(error !== null || isLost || thrown !== null) && (
          <p className="save-bar-words" role={thrown === null ? "alert" : "status"}>
            {thrown === null && <Icon name="attention" />}
            <span>
              {error !== null ? messageFor(error) : isLost ? messages.bad_source : thrown?.words}
            </span>
            {thrown !== null && (
              <button
                type="button"
                className="link-button"
                onClick={() => {
                  put(thrown.typed);
                  setThrown(null);
                }}
              >
                Bring mine back
              </button>
            )}
          </p>
        )}
        <div className="save-bar-line">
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
          <SaveWords {...{ busy, isChanged, isBehind }} isNew={source === null} isKept={!only} />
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
          }}
          onClose={() => {
            setAsks(false);
          }}
        />
      )}
    </div>
  );
}

function SaveWords(props: {
  busy: boolean;
  isNew: boolean;
  isChanged: boolean;
  isBehind: boolean;
  isKept: boolean;
}) {
  const { busy, isNew, isChanged, isBehind, isKept } = props;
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
        !isNew && (
          <>
            <Icon name="check" />
            All changes saved
          </>
        )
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
      <dl className="facts choose">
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
