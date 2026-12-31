/** What a form needs to be saved, and to lose nothing on the way, whatever record it is of. */

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useAction } from "../action";
import { ApiError } from "../api";
import { codeOf, isEnded, useMe, useSession } from "../session";
import type { Begun, DraftStore } from "./drafts";
import type { Keys } from "./useDraft";

/** A record as the server has it. */
export interface Saved {
  id: number;
  revision: number;
}

export interface Difference {
  label: string;
  one: string;
  other: string;
}

/** What is different from one kind of record to another. It stays the same object. */
export interface Way<One, Content, Form, Draft> {
  store: DraftStore<Draft>;
  /** What is kept, for the record with this id, or for a new one. */
  draft: (id: number | null, begun: Begun<Form>) => Draft;
  emptyForm: () => Form;
  formOf: (one: One) => Form;
  /** What the form makes, of the record that it began with. */
  contentOf: (form: Form, one: One | null) => Content;
  isSame: (one: Content, other: Content) => boolean;
  /** What the two do not have in common, for whoever chooses between them. */
  differences: (one: Content, other: Content) => Difference[];
  /** Whether it can be written in. */
  isOpen: (one: One) => boolean;
  /** The codes of the server for one that was saved in another place, or is not open. */
  codes: { changed: string; removed: string };
}

interface Typed<Form> extends Begun<Form> {
  /** Whether it was no other than what is saved, so that a newer one may take its place. */
  same: boolean;
}

const isCode = (error: unknown, code: string) => error instanceof ApiError && error.code === code;

const nothingNew = "There is nothing new to save.";

interface Given<One, Content, Form, Draft> {
  way: Way<One, Content, Form, Draft>;
  /** Null for a new one. */
  one: One | null;
  /** The id for which what is typed is kept, or null for one that never was there. */
  keptFor: number | null;
  /** What was typed before and not saved, if anything. */
  begun: Begun<Form> | null;
  keys: Keys;
  /** Told under which key what is typed is kept, and null when there is nothing unsaved. */
  onDraft: ((key: string | null) => void) | undefined;
  onMade: ((one: One) => void) | undefined;
  server: {
    make: (key: string, content: Content) => Promise<One>;
    save: (id: number, revision: number, content: Content) => Promise<One>;
    reload: () => Promise<One[] | null>;
  };
  /** The field to go to, as this cannot be saved. Null if it can. */
  toMend: (content: Content, form: Form) => string | null;
}

export function useEditor<One extends Saved & Content, Content, Form, Draft extends Begun<unknown>>(
  given: Given<One, Content, Form, Draft>,
) {
  const { way, one, keptFor, begun, keys, onDraft, onMade, server, toMend } = given;
  const { store, contentOf, isSame, codes } = way;
  const { user_key } = useMe();
  const { state, hold } = useSession();
  const { busy, error, run, clear } = useAction();
  const box = useRef<HTMLFormElement>(null);

  const [kept, setTyped] = useState<Typed<Form> | null>(() => begun && { ...begun, same: false });
  const [isKept, setIsKept] = useState(true);
  const [thrown, setThrown] = useState<{ typed: Typed<Form>; words: string } | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const [wrong, setWrong] = useState<{ field: string } | null>(null);
  const [asks, setAsks] = useState(false);

  /** What is saved, as the form would save it again. */
  const asSaved = (one: One) => contentOf(way.formOf(one), one);
  const saved = useMemo(() => {
    const form = one === null ? way.emptyForm() : way.formOf(one);
    return { form, content: way.contentOf(form, one) };
  }, [way, one]);
  // Nothing of it is typed, so what was saved in another place meanwhile is shown at once.
  const typed = kept?.same && kept.revision !== (one?.revision ?? null) ? null : kept;
  const form = typed?.form ?? saved.form;
  const content = useMemo(() => way.contentOf(form, one), [way, form, one]);
  const isChanged = typed !== null && !isSame(content, saved.content);
  const isBehind = isChanged && one !== null && typed.revision !== one.revision;

  const latest = useRef({ typed, isChanged });
  useLayoutEffect(() => {
    latest.current = { typed, isChanged };
  });
  // With words that are not saved the page stays when the session ends.
  useEffect(() => hold(() => latest.current.isChanged, { asksItself: true }), [hold]);

  // One that was left while it was saving has let go of its keys, and its page is another by now.
  const isGone = useRef(false);
  useEffect(() => {
    isGone.current = false;
    return () => {
      isGone.current = true;
    };
  }, []);
  /**
   * Whether what is stored is as this form left it, which stores nothing for what is no change.
   * If not, another form has gone on with these words by now, or thrown them away.
   */
  const mayTouch = ({ key, at, same }: Typed<Form>) => {
    if (!isGone.current) return true;
    const stored = store.draftBy(user_key, key);
    return stored === null ? same : stored.at === at;
  };

  // The key that the page knows of. At first it may know one that is gone, or none.
  const told = useRef<string | null | undefined>(undefined);
  const tell = (key: string | null) => {
    if (told.current === key || isGone.current) return;
    told.current = key;
    onDraft?.(key);
  };
  const tellFirst = useRef(() => {
    tell(begun?.key ?? null);
  });
  useEffect(() => {
    tellFirst.current();
  }, []);

  const keep = (id: number | null, { key, form, revision, at }: Begun<Form>) =>
    store.keepDraft(user_key, way.draft(id, { key, form, revision, at }));
  const put = (next: Typed<Form> | null) => {
    const before = latest.current.typed;
    const last = before ?? next;
    const isOurs = last === null || mayTouch(last);
    latest.current.typed = next;
    setTyped(next);
    if (isOurs && before !== null && before.key !== next?.key)
      store.dropDraft(user_key, before.key);
    if (next === null || next.same) {
      if (isOurs && next !== null) store.dropDraft(user_key, next.key);
      setIsKept(true);
      tell(null);
    } else if (isOurs) {
      setIsKept(keep(keptFor, next));
      tell(next.key);
    }
  };
  const change = (form: Form) => {
    clear();
    setThrown(null);
    setSaid(null);
    put({
      form,
      key: typed?.key ?? keys.next(),
      revision: typed?.revision ?? one?.revision ?? null,
      at: Date.now(),
      same: isSame(contentOf(form, one), saved.content),
    });
  };
  const toTop = () => {
    const first = box.current?.querySelector("select");
    (first ?? box.current?.querySelector<HTMLElement>("[contenteditable]"))?.focus();
  };
  const throwAway = (words: string) => {
    if (typed !== null) setThrown({ typed, words });
    clear();
    setSaid(null);
    setTried(false);
    put(null);
    toTop(); // the button that was pressed goes away
  };

  // What was typed is what is saved by now, as after a save of which the answer was lost.
  const isDone =
    !busy && one !== null && typed !== null && !typed.same && isSame(content, saved.content);
  const settle = useRef<() => void>(undefined);
  useEffect(() => {
    settle.current = () => {
      if (typed === null || one === null) return;
      put({ ...typed, revision: one.revision, same: true });
      clear();
    };
  });
  useEffect(() => {
    if (isDone) settle.current?.();
  }, [isDone]);

  const makeIt = async (sent: Typed<Form>): Promise<void> => {
    await keys.spend(sent.key);
    let made = await server.make(sent.key, content);
    let left: { form: Form; revision: number } | null = null;
    // An answer was lost before, and it was made then, as it was typed at that time.
    if (!isSame(asSaved(made), content)) {
      try {
        made = await server.save(made.id, 1, content);
      } catch (cause) {
        if (!isCode(cause, codes.changed) && !isCode(cause, codes.removed)) throw cause;
        left = { form: sent.form, revision: 1 };
      }
    }
    // Typed while it was on its way.
    const { typed } = latest.current;
    if (typed !== null && typed.form !== sent.form)
      left = { form: typed.form, revision: left?.revision ?? made.revision };
    const isOurs = mayTouch(typed ?? sent);
    put(null);
    // Under the key that is held already. It was sent for this same record.
    if (left !== null && isOurs) keep(made.id, { ...left, key: sent.key, at: Date.now() });
    if (!isGone.current) onMade?.(made);
  };

  const saveIt = async ({ id, revision }: One, sent: Typed<Form>): Promise<void> => {
    let answer: One;
    try {
      answer = await server.save(id, revision, content);
    } catch (cause) {
      // The page then shows what is typed as a new one, once it knows that this one is gone.
      if (isCode(cause, "not_found")) await server.reload();
      const isOther = isCode(cause, codes.changed);
      if (!isOther && !isCode(cause, codes.removed)) throw cause;
      const now = (await server.reload())?.find((one) => one.id === id);
      // Saved the last time already, when only the answer was lost.
      const isThere = now !== undefined && way.isOpen(now) && isSame(asSaved(now), content);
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
  const send = (sent: Typed<Form>) =>
    run(async () => {
      waits.current = false;
      setThrown(null);
      setSaid(null);
      try {
        await (one === null ? makeIt(sent) : saveIt(one, sent));
      } catch (cause) {
        waits.current = isEnded(codeOf(cause));
        throw cause;
      }
    });

  useEffect(() => {
    if (wrong === null) return;
    const place = box.current?.querySelector<HTMLElement>(`[data-field="${wrong.field}"]`);
    const isField = place?.matches("input, textarea, button");
    (isField ? place : place?.querySelector<HTMLElement>("input, [contenteditable]"))?.focus();
  }, [wrong]);

  const submit = () => {
    if (busy) return;
    setTried(true);
    const field = toMend(content, form);
    if (field !== null) {
      setThrown(null);
      setSaid(null);
      setWrong({ field });
      return;
    }
    // What is saved may still be better in another form, such as a date that was kept as words.
    if (!isChanged && (one === null || isSame(content, one))) {
      setSaid(nothingNew);
      return;
    }
    if (isBehind) setAsks(true);
    else
      void send(
        typed ?? {
          ...{ form, key: keys.next(), revision: one?.revision ?? null },
          ...{ at: Date.now(), same: true },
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

  return {
    ...{ box, form, content, change, submit, busy, error },
    /** Whether it was tried to save it, so that it is said what is wrong. */
    tried,
    /** Where to go, as something is wrong there. A new one each time. */
    wrong,
    ...{ isChanged, isBehind },
    /** What is typed and not saved, also what this render does not know of yet. */
    now: () => {
      const { typed } = latest.current;
      return typed === null || typed.same ? null : typed;
    },
    isNew: one === null,
    /** Whether the browser keeps all that is typed in this window. */
    isKept: isKept && !store.isOnlyHere(user_key),
    discard: () => {
      throwAway("Your changes are gone from the form.");
    },
    /** What was done last, and whether what is gone can come back. */
    said: thrown?.words ?? said,
    bringBack:
      thrown === null
        ? null
        : () => {
            put(thrown.typed);
            setThrown(null);
            toTop(); // the button that was pressed goes away
          },
    /** Two windows have changed the same. Neither is lost before someone has chosen. */
    choice:
      asks && isBehind
        ? {
            differences: way.differences(content, one),
            onKeep: () => {
              setAsks(false);
              void send(typed);
            },
            onTake: () => {
              setAsks(false);
              throwAway("This is what was saved in the other place.");
            },
            onClose: () => {
              setAsks(false);
            },
          }
        : null,
  };
}

export type Editor = Omit<
  ReturnType<typeof useEditor<Saved, unknown, unknown, Begun<unknown>>>,
  "form" | "content" | "change"
>;
