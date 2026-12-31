import type { Editor as TextEditor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { Selection, TextSelection } from "@tiptap/pm/state";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { Link, useLocation, useNavigate, useParams } from "react-router";
import { ChapterComments } from "../comments/ChapterComments";
import { DetailsName } from "../comments/DetailsName";
import type { Range } from "../comments/inText";
import { messageFor } from "../messages";
import { useMe, useSession } from "../session";
import { Button, ButtonLink } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { NotSaved, onlyInWindow } from "../ui/NotSaved";
import { Float } from "../ui/Float";
import { Icon } from "../ui/Icon";
import { Layout } from "../ui/Layout";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";
import { useMedia } from "../useMedia";
import { useBookMarks } from "../writing/bookMarks";
import * as changes from "../writing/changes";
import { copyWords } from "../writing/copyWords";
import { ChapterList } from "../writing/ChapterList";
import { setHeading, typeIn } from "../writing/commands";
import { elementAt, lineBeside, showCursor, toMark, toPhoto } from "../writing/cursor";
import { Editor } from "../writing/Editor";
import { passageOf, rangeOf, showFound } from "../writing/found";
import { forgetPlace, keepPlace, placeIn } from "../writing/lastPlace";
import { ask } from "../writing/asked";
import {
  markSection,
  marksOf,
  placeOf,
  removeMark,
  setNote,
  stopHere,
  type MarkPlace,
} from "../writing/marking";
import {
  MarkList,
  MarkPanel,
  MarkStrip,
  SectionMarks,
  seenIn,
  spoken,
  titleOf,
} from "../writing/Marks";
import { HeldWords } from "../writing/HeldWords";
import { CiteDialog } from "../writing/notes/CiteDialog";
import type { Cited } from "../writing/notes/CiteMenu";
import { footnoteAt, insertSourceNeeded } from "../writing/notes/commands";
import { NoteList } from "../writing/notes/NoteList";
import { noteIn, NotePanel } from "../writing/notes/NotePanel";
import { noteAt } from "../writing/notes/numbers";
import { useNewNote } from "../writing/notes/useNewNote";
import { useNotes } from "../writing/notes/useNotes";
import { wordsOf } from "../writing/notes/words";
import { useOutline } from "../writing/outline";
import { PageTitle } from "../writing/PageTitle";
import { usePanels, type Side } from "../writing/panels";
import { may } from "../writing/places";
import { photoAt, selectedPhoto } from "../writing/photos/commands";
import { PHOTO } from "../writing/photos/shape";
import { NOT_PASTED, useTextPhotos } from "../writing/photos/useTextPhotos";
import { useShownPhotos } from "../writing/photos/useShownPhotos";
import { countWords, headingsOf, positionOf, type Place } from "../writing/reading";
import { SaidAloud, SaveState } from "../writing/SaveState";
import type { SaveState as State } from "../writing/saving";
import { SidePanel, useSettled, type About } from "../writing/SidePanel";
import { FocusBar, TextSize, Toolbar, UndoButtons, ViewSwitch } from "../writing/Toolbar";
import {
  FIRST_SUGGESTED,
  SuggestionBar,
  useSuggestions,
} from "../writing/suggestions/SuggestionBar";
import { suggestionsIn } from "../writing/suggestions/suggestion";
import { useTags } from "../writing/tags/useTags";
import { takeFor } from "../writing/taken";
import { everyPiece, findPiece, isPart, numbered, rowsOf, titled } from "../writing/tree";
import { addressOf, isField, isIn, typedAhead } from "../writing/typedAhead";
import type { Heading, OutlineData, PieceText, Shelf } from "../writing/types";
import {
  NotCopied,
  OfferButtons,
  useOffered,
  WaitingWords,
  whenOf,
  wordsFor,
} from "../writing/UnsentWords";
import { useDesks, useNews } from "../writing/useDesks";
import { useOpenPiece } from "../writing/useOpenPiece";
import { RestoredFloat, useRestored } from "../writing/Restored";
import { versionsPath } from "../writing/versions";
import { useMarkKeys, useView } from "../writing/views";
import { NotFound } from "./NotFound";

export function Write() {
  const { pieceId = "" } = useParams();
  if (!/^[1-9]\d{0,9}$/.test(pieceId)) return <NotFound />;
  // Another piece is another screen, so that nothing of the one before is left on it.
  return <WritePiece key={pieceId} id={Number(pieceId)} />;
}

/** This long after a key, the lists beside the text follow it. */
const FOLLOW_MS = 150;

const LINK_GONE = "What this link led to is not in the text any more.";
const WORDS_GONE = "The words you looked for are not at this place any more.";
const NOTES_MISSING = "The private notes stayed in the browser where you cut or copied this.";
const TAGS_MISSING =
  "The tags of people and places stayed in the browser where you cut or copied this.";

/** So long a link waits for the last save, so that the next page already knows of it. */
const LEAVE_MS = 1_500;
/** After it nothing can be sent any more, so signing out waits longer, and then says so. */
const SIGN_OUT_MS = 2_000;

/** Whether it is so by then. */
const inTime = (work: Promise<boolean>, ms: number) => {
  const late = new Promise<false>((resolve) => {
    setTimeout(resolve, ms, false);
  });
  return Promise.race([work, late]);
};

const chapterShelves: Shelf[] = ["front", "body", "back", "loose"];

/** The outline with the sections of the open piece as they are in its text now. */
function withLive(
  outline: OutlineData,
  id: number,
  live: Heading[],
  words: number,
  come_back: number,
  photos: number,
): OutlineData {
  const put = <T extends OutlineData["body"][number]>(entry: T): T => {
    if (isPart(entry)) return { ...entry, chapters: entry.chapters.map(put) };
    return entry.id === id ? { ...entry, sections: live, words, come_back, photos } : entry;
  };
  return {
    ...outline,
    front: outline.front.map(put),
    body: outline.body.map(put),
    back: outline.back.map(put),
    loose: outline.loose.map(put),
    aside: outline.aside.map(put),
  };
}

function WritePiece({ id }: { id: number }) {
  const { user_key, role } = useMe();
  const { outline, error, change, clearError, drafts } = useOutline();
  const { state: session } = useSession();
  const here = useOpenPiece(id);
  const { replacing } = useNews();
  const desks = useDesks();
  const { opened, saving, busy, flush, keep } = here;
  const navigate = useNavigate();
  const address = useLocation();
  const { hash } = address;
  const passage = passageOf(address.state);
  const [panels, showPanel] = usePanels(user_key);
  const [sheet, setSheet] = useState<Side | null>(null);
  const [editor, setEditor] = useState<TextEditor | null>(null);
  const [text, setText] = useState<Node | null>(null);
  const [place, setPlace] = useState<Place>({
    ...{ heading_id: null, marks: [], tags: [], in_title: false, note: null, photo: null },
  });
  /** The mark or note that was made or pressed last, until the cursor moves. */
  const [asked, setAsked] = useState<string | null>(null);
  const [unfolded, setUnfolded] = useState<ReadonlySet<number>>(() => new Set([id]));
  const [stuck, setStuck] = useState<Stuck | null>(null);
  /** What the person should know once, though nothing went wrong with the text. */
  const [notice, setNotice] = useState<string | null>(null);
  const isWide = useMedia("(width >= 48rem)");
  const fits: Record<Side, boolean> = { chapters: isWide, details: useMedia("(width >= 68rem)") };
  const hasFinger = useMedia("(any-pointer: coarse)");
  // With Undo and Tag there is no room for the text size over the page. The details have it then.
  const hasSize = useMedia("(width >= 90rem)") || !hasFinger;
  const page = useRef<HTMLDivElement>(null);
  const started = useRef<Element | null>(null);
  const pressed = useRef<Side | null>(null);

  const piece =
    opened.is === "open" ? opened.desk.piece : opened.is === "elsewhere" ? opened.piece : null;
  const shownPhotos = useShownPhotos(
    id,
    opened.is === "open" ? opened.text : opened.is === "elsewhere" ? opened.piece.text : null,
  );
  const editable = opened.is === "open" && !saving.locked && may(role, "work in a chapter");

  const openAgain = (take: boolean) => {
    // As when it was first opened, there may be no field for the letters until it is there.
    if (!editable) typedAhead.resume();
    void here.openAgain(take);
  };

  // --- what is typed before the text is there

  const isHere = useRef(false);
  useLayoutEffect(() => {
    const path = `/write/${id}`;
    isHere.current = true;
    typedAhead.shown(path, user_key);
    return () => {
      isHere.current = false;
      // StrictMode takes the screen away and back at once.
      queueMicrotask(() => {
        if (!isHere.current) typedAhead.left(path);
      });
    };
  }, [id, user_key]);
  const isReadOnly = opened.is !== "opening" && !busy && !editable;
  useEffect(() => {
    if (isReadOnly) typedAhead.settle();
  }, [isReadOnly]);

  // --- what the text says, shortly after it changed

  const follow = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef<TextEditor | null>(null);
  const isShown = (side: Side) => fits[side] && panels[side];
  const settleText = () => {
    clearTimeout(follow.current);
    follow.current = undefined;
    const now = latest.current;
    if (now === null || now.isDestroyed) return;
    setText(now.state.doc);
    if (opened.is === "open")
      keepPlace(user_key, {
        ...{ piece: id, position: now.state.selection.head, size: now.state.doc.content.size },
        revision: here.revision(),
      });
  };
  const settle = useRef(settleText);
  useLayoutEffect(() => {
    settle.current = settleText;
  });
  // What follows the text also moves what is beside it. A link that moves away between the press
  // and the release is not followed, so the lists wait for the end of it.
  const isPressed = useRef(false);
  const hasToFollow = useRef(false);
  const [soon] = useState(() => () => {
    if (isPressed.current) hasToFollow.current = true;
    else
      follow.current ??= setTimeout(() => {
        // At once, or a press could come before the lists have moved.
        flushSync(() => {
          settle.current();
        });
      }, FOLLOW_MS);
  });
  useEffect(() => {
    const press = (event: PointerEvent) => {
      if (event.button !== 0) return;
      isPressed.current = true;
      if (follow.current === undefined) return;
      clearTimeout(follow.current);
      follow.current = undefined;
      hasToFollow.current = true;
    };
    const release = () => {
      isPressed.current = false;
      if (!hasToFollow.current) return;
      hasToFollow.current = false;
      soon(); // the click is still to come
    };
    const hide = () => {
      settle.current();
    };
    window.addEventListener("pointerdown", press, { capture: true });
    window.addEventListener("pointerup", release, { capture: true });
    window.addEventListener("pointercancel", release, { capture: true });
    window.addEventListener("contextmenu", release, { capture: true }); // it may take the release
    window.addEventListener("pagehide", hide);
    return () => {
      window.removeEventListener("pointerdown", press, { capture: true });
      window.removeEventListener("pointerup", release, { capture: true });
      window.removeEventListener("pointercancel", release, { capture: true });
      window.removeEventListener("contextmenu", release, { capture: true });
      window.removeEventListener("pagehide", hide);
      hide();
    };
  }, [soon]);

  const live = useMemo(() => (text === null ? null : headingsOf(text)), [text]);
  const words = text === null ? (piece?.words ?? 0) : countWords(text);
  const marks = useMemo(() => (text === null ? null : marksOf(text)), [text]);

  // --- going to a place

  /** What was typed on the way here goes where the cursor is now. */
  const takeWords = (made: TextEditor, waits: boolean) => {
    typeIn(made, typedAhead.take());
    if (!waits) return;
    typedAhead.receive((words) => {
      if (made.isDestroyed) return;
      made.view.dom.focus({ preventScroll: true });
      typeIn(made, words);
    });
  };

  /** Gives the keys to the text, where the cursor is. */
  const focusText = () => {
    if (editor?.isEditable !== true) return;
    const focus = !hasFinger && !typedAhead.isAway();
    if (focus) editor.view.focus();
    else if (hasFinger) page.current?.querySelector("h1")?.focus({ preventScroll: true });
    takeWords(editor, !focus);
  };
  const writing = {
    path: `/write/${id}`,
    focus: focusText,
    putIn:
      editor === null || !editable
        ? null
        : (words: string) => {
            goOnHere();
            const { selection, tr } = editor.state;
            // After words that are marked, and not in their place.
            if (selection instanceof TextSelection && !selection.empty)
              editor.view.dispatch(tr.setSelection(TextSelection.near(selection.$to, -1)));
            typeIn(editor, words);
            showCursor(editor.view);
            focusText();
          },
    keepClear: () => {
      if (editor === null) return;
      const { top } = editor.view.coordsAtPos(editor.state.selection.head);
      // Whoever reads somewhere else is not taken away from there.
      if (top > 0 && top < window.innerHeight) showCursor(editor.view);
    },
  };

  /** `isLink`: it came from somewhere that may not know what is in the text now. */
  const jump = (heading: string | null, focus = !hasFinger, isLink = false) => {
    if (editor === null) return;
    const { doc, tr } = editor.state;
    const photo = heading === null ? null : photoAt(editor.state, heading);
    if (photo !== null) {
      toPhoto(editor, photo);
      if (focus) editor.view.focus();
      if (editor.isEditable) takeWords(editor, !focus);
      return;
    }
    const at = heading === null ? 0 : positionOf(doc, heading);
    const mark = heading === null || at !== null ? null : placeOf(doc, heading);
    if (at === null) {
      if (mark !== null) {
        toMark(editor, mark);
        if (focus) editor.view.focus();
      } else if (isLink) setNotice(LINK_GONE);
      // At the mark, or where the cursor is if what was asked for is gone by now.
      if (editor.isEditable) takeWords(editor, mark === null || !focus);
      return;
    }
    editor.view.dispatch(tr.setSelection(TextSelection.near(doc.resolve(at + 1))));
    if (focus) editor.view.focus();
    const target = heading === null ? null : editor.view.nodeDOM(at);
    if (target instanceof Element) target.scrollIntoView({ block: "start" });
    else window.scrollTo(0, 0);
    if (editor.isEditable) takeWords(editor, !focus);
  };

  /** Once, when the text is there: to the place asked for, or where it was left. */
  const arrive = (made: TextEditor) => {
    const { doc, tr } = made.state;
    const isToFirst = hash === `#${FIRST_SUGGESTED}`;
    const first = isToFirst ? suggestionsIn(doc)[0]?.to : undefined;
    const asked = hash === "" ? null : positionOf(doc, hash.slice(1));
    const photo = hash === "" ? null : photoAt(made.state, hash.slice(1));
    const mark = hash === "" || asked !== null ? null : placeOf(doc, hash.slice(1));
    const spot = passage === null ? null : rangeOf(doc, passage);
    const isTitle = passage?.block === null;
    if (passage !== null && !isTitle && spot === null) setNotice(WORDS_GONE);
    else if (
      hash !== "" &&
      !isToFirst &&
      spot === null &&
      asked === null &&
      photo === null &&
      mark === null
    )
      setNotice(LINK_GONE);
    const { size } = doc.content;
    const last = placeIn(user_key, { piece: id, revision: here.revision(), size });
    const place = asked === null ? (mark ?? first ?? (isTitle ? 0 : last) ?? 0) : asked + 1;
    const at = spot === null ? place : spot.to;
    tr.setSelection(TextSelection.near(doc.resolve(at), spot === null ? 1 : -1));
    // Nobody went to the photo that is there.
    if (selectedPhoto(tr) !== null) tr.setSelection(lineBeside(tr.selection));
    made.view.dispatch(spot === null ? tr : showFound(tr, spot));
    // Whoever has gone somewhere else while it was opening stays there.
    const active = document.activeElement;
    const isTyping = typedAhead.words() !== "";
    const isFree =
      // Nor may it take the keys of someone who has gone on to another chapter.
      !typedAhead.isAway() &&
      (active === null ||
        active === document.body ||
        active === started.current ||
        (isTyping && !isField(active) && !isIn(active, "dialog, [role='dialog']")));
    // Without a key, a device with a finger would only bring its keyboard up over the page.
    const waits = hasFinger && !isTyping;
    if (isFree && waits) page.current?.querySelector("h1")?.focus({ preventScroll: true });
    else if (isFree) made.view.dom.focus({ preventScroll: true });
    // StrictMode makes the editor twice at once, and only the second one stays.
    queueMicrotask(() => {
      if (!made.isDestroyed && made.isEditable) takeWords(made, isFree && waits);
    });
    window.scrollTo(0, 0);
    if (photo !== null && spot === null) {
      toPhoto(made, photo);
      return;
    }
    if (at <= 1) return;
    if (spot !== null) {
      made.view.dom.querySelector(".found")?.scrollIntoView({ block: "center" });
      return;
    }
    elementAt(made)?.scrollIntoView({ block: asked === null ? "center" : "start" });
  };
  const arrived = useRef(arrive);
  useLayoutEffect(() => {
    arrived.current = arrive;
  });
  useLayoutEffect(() => {
    // Such as the link to it that is about to go, with the focus it has.
    started.current = document.activeElement;
  }, []);
  const [ready] = useState(() => (made: TextEditor | null) => {
    // The last letters before it goes, or the cursor would be before them the next time.
    if (made === null && follow.current !== undefined) settle.current();
    latest.current = made;
    setEditor(made);
    if (made === null) return;
    setText(made.state.doc);
    arrived.current(made);
  });
  // So that opening it again leads to where it was left, and not to the section of the link.
  const isThere = editor !== null;
  const isSent = passage !== null;
  useEffect(() => {
    if (isThere && (hash !== "" || isSent)) void navigate(`/write/${id}`, { replace: true });
  }, [isThere, hash, isSent, id, navigate]);

  // --- leaving, only when nothing is lost by it

  const leaving = useRef(0);
  /** For whoever goes on writing meanwhile: the page must not go from under their hands. */
  const stay = () => {
    leaving.current += 1;
  };
  const goOnHere = () => {
    stay();
    typedAhead.cancel();
  };
  /** For all that is written in: the title and the text, and the notes beside them. */
  const staying = {
    ...{ onKeyDownCapture: goOnHere, onInputCapture: goOnHere, onPointerDownCapture: goOnHere },
  };
  /** Does it when this is so, or asks. The last thing that was pressed is what counts. */
  const goWhen = async (isSafe: () => Promise<boolean>, go: () => void, signsOut: boolean) => {
    stay();
    const mine = leaving.current;
    const safe = await isSafe();
    if (leaving.current !== mine) return;
    if (safe) go();
    else setStuck({ go, signsOut, isAtRisk: desks.isAtRisk() });
  };
  /** Once it is saved, or in a moment if the words are kept here, from where they are sent later. */
  const leave = (go: () => void) =>
    goWhen(
      async () => (await inTime(flush(), LEAVE_MS)) || (await inTime(keep(), LEAVE_MS)),
      go,
      false,
    );
  /** After it, nothing more can be sent. */
  const signOut = (go: () => void) =>
    goWhen(async () => (await inTime(flush(), SIGN_OUT_MS)) && !desks.isAtRisk(), go, true);
  const onLink = (event: MouseEvent) => {
    const link = event.target instanceof Element ? event.target.closest("a") : null;
    if (link === null || link.target !== "" || link.origin !== location.origin) return;
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    event.preventDefault();
    event.stopPropagation();
    const { search, hash: section } = link;
    const pathname = addressOf(link.pathname, user_key);
    setSheet(null);
    if (pathname === `/write/${id}`) {
      stay();
      // The first letters may come before the text has the focus. It takes them with the jump.
      if (editor?.isEditable === true) typedAhead.resume();
      // After the sheet has given the focus back.
      setTimeout(() => {
        const focus = !hasFinger && !typedAhead.isAway();
        // "Write" leads to where the cursor is.
        if (link.pathname !== pathname) focusText();
        else jump(section === "" ? null : section.slice(1), focus, true);
      });
      return;
    }
    void leave(() => void navigate(pathname + search + section));
  };

  // --- the lists beside the text

  const now = useMemo(
    () =>
      outline === null || live === null
        ? outline
        : withLive(
            outline,
            id,
            live,
            words,
            (marks ?? []).filter(({ kind }) => kind === "comeBack").length,
            text?.children.filter(({ type }) => type.name === PHOTO).length ?? 0,
          ),
    [outline, live, words, marks, text, id],
  );
  const freshRows = useMemo(() => {
    if (now === null) return [];
    const folded = new Set(everyPiece(now).map(({ entry }) => entry.id));
    for (const open of unfolded) folded.delete(open);
    const isAside = now.aside.some((one) => one.id === id);
    return rowsOf(now, isAside ? [...chapterShelves, "aside"] : chapterShelves, folded);
  }, [now, unfolded, id]);
  // The same array for as long as the list says the same.
  const listed = JSON.stringify(
    freshRows.map(({ key, title, number, depth, sections, folded }) => [
      ...[key, title, number, depth, sections, folded],
    ]),
  );
  const rows = useMemo(() => freshRows, [listed]);
  const [onFold] = useState(() => (which: number) => {
    setUnfolded((open) => {
      const next = new Set(open);
      if (!next.delete(which)) next.add(which);
      return next;
    });
  });

  const found = now === null ? null : findPiece(now, id);
  const entry = found !== null && !isPart(found.entry) ? found.entry : null;
  const title = entry?.title ?? piece?.title ?? "";
  const number = entry?.number ?? piece?.number ?? null;
  const kind = number === null ? "piece" : "chapter";
  const item = { piece_id: id };
  const heading = headingAt(live, place.heading_id);
  const current = heading === null || !unfolded.has(id) ? `${id}` : `${id}.${heading.id}`;

  const note = useSettled((note: string) => {
    void change(changes.setNote(item, title, note)).then((outcome) => {
      if (drafts.notes.get(`${id}`) !== note) return;
      drafts.sending.delete(`${id}`);
      if (outcome !== null) drafts.notes.delete(`${id}`);
    });
  });
  // One that could not be saved because the session had ended is sent when the person is back.
  const isBack = session.status === "in" && session.expired === undefined;
  useEffect(() => {
    const words = drafts.notes.get(`${id}`);
    if (!isBack || words === undefined) return;
    drafts.sending.add(`${id}`);
    note.later(words);
  }, [isBack, drafts, id, note]);
  const about: About =
    heading !== null
      ? {
          ...{ key: heading.id, title: titled(heading.title), status: heading.status },
          ...{
            where: `In ${numbered({ title, number })}`,
            words: heading.words,
            note: heading.note,
          },
        }
      : {
          ...{
            key: "piece",
            title: titled(title),
            status: entry?.status ?? piece?.status ?? "drafting",
          },
          ...{ where: number === null ? null : `Chapter ${number}`, words },
          note: drafts.notes.get(`${id}`) ?? entry?.note ?? piece?.note ?? "",
        };
  const headingTitle = { 0: `This ${kind}`, 1: "This section", 2: "This topic" }[
    heading?.level ?? 0
  ];

  // --- the views, and the private marks

  const { view, setView, leaveFocus } = useView(user_key, editor);
  const isFocus = view === "focus";
  const seen = seenIn(view);
  const visible = (marks ?? []).filter(({ kind }) => seen.includes(kind));
  const atCursor = visible.filter((mark) => mark.on !== "section" && place.marks.includes(mark.id));
  const ofSection = visible.filter(
    (mark) => mark.on === "section" && mark.heading_id === place.heading_id,
  );
  /** The mark whose note is over the page, where the details are not beside it. */
  const [noteOf, setNoteOf] = useState<string | null>(null);
  const stripped = [...atCursor, ...ofSection].find((mark) => mark.id === noteOf);
  const toText = () => {
    // A text that is only read takes the keys too, to go through it.
    if (editor?.isEditable === false) editor.view.dom.focus({ preventScroll: true });
    else editor?.view.focus();
  };
  /** Shows the note of a mark that the cursor is at, to write in at once. */
  const openNote = (mark: string, focus = true) => {
    flushSync(() => {
      if (editor !== null) ask(editor, mark);
      settle.current();
      setNoteOf(isShown("details") && !isFocus ? null : mark);
    });
    if (!focus) return;
    // In Focus the one in the details is there too, but hidden.
    const field = document.querySelector<HTMLTextAreaElement>(
      `[data-mark-note="${mark}"]:not([hidden] *)`,
    );
    field?.focus();
    field?.setSelectionRange(field.value.length, field.value.length);
  };
  const stop = () => {
    if (editor === null || !editable) return;
    stay();
    const made = stopHere(editor);
    if (made !== null) openNote(made);
  };
  /** One of these was pressed: the next after the one the cursor is at. */
  const onMarks = (ids: string[]) => {
    newNote.end();
    const known = ids.filter((one) => visible.some((mark) => mark.id === one));
    const last = known.findLastIndex(
      (one) => place.marks.includes(one) || one === noteOf || ofSection.some((m) => m.id === one),
    );
    const next = known[(last + 1) % known.length];
    if (editor === null || next === undefined) return;
    const at = placeOf(editor.state.doc, next);
    if (at === null) return;
    const { doc, tr } = editor.state;
    editor.view.dispatch(tr.setSelection(TextSelection.near(doc.resolve(at))));
    openNote(next, !hasFinger);
  };
  /** Open while a source is chosen for a new footnote. */
  const [cites, setCites] = useState<{ to: string | null } | null>(null);
  const newNote = useNewNote({
    ...{ editor, editable, text },
    isShown: sheet === "details" || (isShown("details") && !isFocus),
    onLeave: () => {
      backToText();
    },
  });
  const cite = (what: Cited) => {
    if (editor === null || !editable) return;
    stay();
    newNote.end();
    if (what === "needed") {
      insertSourceNeeded(editor);
      toText();
    } else if (what === "source") setCites({ to: null });
    else if (what === "more") setCites({ to: footnoteAt(editor.state)?.id ?? null });
    else {
      newNote.begin();
      if (!isShown("details") || isFocus) setSheet("details");
    }
  };
  /** Closes what is over the page first, as that gives the focus back to where it was. */
  const backToText = () => {
    flushSync(() => {
      setCites(null);
      newNote.end();
      if (newNote.panel !== null) setSheet(null);
    });
    toText();
    if (editor !== null) showCursor(editor.view);
  };
  const leaveNote = () => {
    flushSync(() => {
      if (sheet === "details") setSheet(null);
    });
    toText();
  };
  /** To the words that a guest has commented on. */
  const toWords = (spot: Range) => {
    if (editor === null) return;
    stay();
    flushSync(() => {
      setSheet(null);
    });
    const { doc, tr } = editor.state;
    tr.setSelection(TextSelection.near(doc.resolve(spot.to), -1));
    editor.view.dispatch(showFound(tr, spot));
    if (!hasFinger) editor.view.focus();
    editor.view.dom.querySelector(".found")?.scrollIntoView({ block: "center" });
  };
  const notes = useNotes(editor);
  const tags = useTags({
    ...{ userKey: user_key, piece: id, editor, editable, text, place },
    onGo: (tag) => {
      stay();
      flushSync(() => {
        setSheet(null);
      });
      jump(tag);
    },
    onChanged: () => {
      settle.current();
    },
    onLeave: () => {
      if (!hasFinger) toText();
    },
  });
  const photos = useTextPhotos({
    ...{ facts: shownPhotos.facts, editor, editable, text, place },
    onChanged: () => {
      settle.current();
    },
    onRemoved: () => {
      setSheet(null);
      if (!hasFinger) toText();
    },
    onLeave: () => {
      // The keys of a phone would cover the photo that was just put in.
      if (!hasFinger) toText();
    },
    onFiles: () => {
      setNotice(NOT_PASTED);
    },
  });
  const beginPhoto = () => {
    stay();
    newNote.end();
    photos.begin();
  };
  const isAsked = (mark: MarkPlace) => mark.id === asked;
  const isOfSection = ofSection.some(isAsked);
  const marksHere = isOfSection ? [] : atCursor;
  const noteHere = isOfSection || atCursor.some(isAsked) ? null : noteIn(text, place.note);
  const tagsHere = isOfSection || isFocus ? false : tags.panel;
  const [only] = marksHere;
  const detailsTitle =
    (newNote.panel === null
      ? photos.panel === false
        ? noteHere?.title
        : "Photo"
      : newNote.title) ??
    (only === undefined
      ? tagsHere === false
        ? headingTitle
        : tags.title
      : marksHere.length === 1
        ? titleOf(only)
        : "Your marks here");
  const markActions = {
    editable,
    onNote: (mark: string, words: string, visit: number) => {
      if (editor === null) return false;
      setNote(editor, mark, words, visit);
      return true;
    },
    onRemove: (mark: string) => {
      if (editor !== null) removeMark(editor, mark);
      setNoteOf(null);
      if (!hasFinger) toText();
    },
    onLeave: () => {
      setNoteOf(null);
      toText();
    },
  };
  takeFor(user_key);
  useMarkKeys({
    editor,
    editable,
    view,
    setView,
    leaveFocus,
    stop,
    cite: () => {
      cite("source");
    },
    tag: tags.begin,
    photo: beginPhoto,
  });
  // Focus takes the button away that was pressed with a key, and so does leaving it.
  const wasFocus = useRef(isFocus);
  useEffect(() => {
    if (wasFocus.current === isFocus) return;
    wasFocus.current = isFocus;
    if (document.activeElement === null || document.activeElement === document.body) toText();
  });
  const heard = place.in_title ? [...ofSection, ...atCursor] : atCursor;
  const heardOf = heard.map(({ id }) => id).join(" ");
  // Said when the cursor comes to them, and not at each letter of a note.
  const said = useMemo(() => {
    const line = notes.lines.find(({ id }) => id === place.note);
    const its = line === undefined ? "" : `Footnote ${line.number}. ${wordsOf(line.runs)}`;
    return `${its} ${spoken(heard)} ${isFocus ? "" : tags.said} ${photos.said}`.trim();
  }, [heardOf, place.note, tags.said, photos.said, isFocus]);

  // --- the screen

  const isListed = sheet === "chapters" || (fits.chapters && panels.chapters && !isFocus);
  const isEditing = view === "editing";
  const suggestions = useSuggestions(editor, editable && isEditing);
  const book = useBookMarks({
    ...{ userKey: user_key, outline: now, id, live: marks, all: isEditing },
    suggested: useMemo(() => (text === null ? null : suggestionsIn(text).length), [text]),
    // At the end of them it is said which chapter has some still.
    on: isListed || suggestions.isDone,
  });
  const list = (
    <>
      <ChapterList rows={rows} current={current} piece={id} onFold={onFold} />
      <MarkList
        book={book}
        editing={isEditing}
        decides={may(role, "work in a chapter")}
        now={{ piece: id, marks: new Set([...place.marks, place.note ?? ""]) }}
      />
    </>
  );
  const panel =
    newNote.panel !== null ? (
      newNote.panel
    ) : photos.panel !== false ? (
      photos.panel
    ) : noteHere !== null || marksHere.length > 0 || tagsHere !== false ? (
      <>
        {noteHere !== null && editor !== null && text !== null && place.note !== null && (
          <NotePanel
            // Read again, the text may say something else than its fields know.
            key={`${opened.is === "open" ? opened.desk.token : "reading"} ${place.note}`}
            {...{ editor, editable, text, notes, id: place.note, onLeave: leaveNote }}
            onChanged={() => {
              settle.current();
            }}
            onRemoved={() => {
              setSheet(null);
              if (!hasFinger) toText();
            }}
          />
        )}
        {marksHere.length > 0 && (
          <MarkPanel marks={marksHere} title={about.title} {...markActions} />
        )}
        {tagsHere}
      </>
    ) : (
      piece !== null && (
        <SidePanel
          about={about}
          editable={editable}
          onStatus={(status) => {
            if (heading === null) void change(changes.setStatus(item, title, status));
            else if (editor !== null) setHeading(editor, heading.id, { status });
          }}
          onNote={(words, visit) => {
            if (heading === null) {
              drafts.notes.set(`${id}`, words);
              drafts.sending.add(`${id}`);
              note.later(words);
              return "later";
            }
            if (editor === null) return false;
            setHeading(editor, heading.id, { note: words }, visit);
            return true;
          }}
        >
          {heading !== null && (
            <SectionMarks
              marks={ofSection}
              seen={seen}
              onMark={(kind) => {
                if (editor !== null) markSection(editor, heading.id, kind);
                settle.current();
              }}
              {...markActions}
            />
          )}
        </SidePanel>
      )
    );
  const comments = <ChapterComments piece={id} editor={editor} onGo={toWords} />;
  const toVersions = (
    <a className="link link-tall" href={versionsPath(id)}>
      Earlier versions
    </a>
  );
  const size = (
    <div className="about-line">
      <span>Text size</span>
      <TextSize />
    </div>
  );
  const toggle = (side: Side, on: boolean) => {
    if (fits[side]) showPanel(side, on);
    else setSheet(side);
    // The button that was pressed goes, and its opposite comes.
    if (fits[side]) pressed.current = side;
  };
  useLayoutEffect(() => {
    if (pressed.current === null) return;
    page.current?.querySelector<HTMLElement>(`[data-side="${pressed.current}"]`)?.focus();
    pressed.current = null;
  });
  const hide = (side: Side) => <SideButton piece={id} side={side} shown onPress={toggle} />;
  const bringBack = (side: Side) =>
    !isShown(side) && <SideButton piece={id} side={side} shown={false} onPress={toggle} />;
  const reading = opened.is === "elsewhere";

  let main: ReactNode;
  if (opened.is === "problem")
    main = (
      <Problem
        code={opened.code}
        forget={() => {
          forgetPlace(user_key, id);
        }}
        retry={() => {
          openAgain(false);
        }}
        busy={busy}
      />
    );
  else
    main = (
      <>
        {isWide && !isFocus && (
          <div className="tools">
            {bringBack("chapters")}
            <Toolbar
              {...{ editor, editable, view, onStop: stop, onCite: cite }}
              onTag={tags.begin}
              onPhoto={beginPhoto}
            />
            {hasFinger && (
              <div className="tool-pair">
                <UndoButtons editor={editor} editable={editable} />
              </div>
            )}
            {fits.details && hasSize && <TextSize />}
            <ViewSwitch view={view} onView={setView} />
            {bringBack("details")}
          </div>
        )}
        {suggestions.isShown && editor !== null && (
          <div className="contents" {...staying}>
            <SuggestionBar {...{ editor, of: suggestions, book, onLeave: toText }} />
          </div>
        )}
        <div className="paper" {...staying}>
          <WaitingWords />
          {opened.is === "elsewhere" && (
            <OpenElsewhere
              piece={opened.piece}
              code={opened.code}
              busy={busy}
              take={() => {
                openAgain(true);
              }}
            />
          )}
          {opened.is === "open" && !editable && <HeldWords inNotice />}
          {piece === null || !shownPhotos.isReady ? (
            <p className="loading" role="status">
              {replacing.includes(id)
                ? "An earlier version of this is being restored. It opens when that is done."
                : "Opening the page"}
            </p>
          ) : (
            <>
              <PageTitle
                title={title}
                editable={may(role, "work in a chapter") && opened.is === "open"}
                kind={kind}
                onRename={(words) => void change(changes.rename(item, words))}
                onTyping={(isTyping) => {
                  drafts.typing = isTyping;
                }}
                onDone={() => {
                  if (editor === null) return;
                  const { doc, tr } = editor.state;
                  editor.view.dispatch(tr.setSelection(Selection.atStart(doc)).scrollIntoView());
                  editor.view.focus();
                }}
              />
              <Editor
                key={opened.is === "open" ? opened.desk.token : "reading"}
                text={opened.is === "open" ? opened.text : piece.text}
                editable={editable}
                label={`Text of ${titled(title)}`}
                photos={shownPhotos.facts}
                onChange={(doc) => {
                  if (opened.is === "open") opened.desk.changed(() => doc.toJSON() as object);
                  soon();
                }}
                onPlace={(next, asked) => {
                  setPlace(next);
                  setAsked(asked);
                  soon();
                }}
                onMarks={onMarks}
                onNote={(note) => {
                  newNote.end();
                  // The press has selected it already, but not in every browser.
                  const at = editor === null ? null : placeOf(editor.state.doc, note);
                  if (editor !== null && at !== null && noteAt(editor.state)?.attrs.id !== note)
                    editor.commands.setTextSelection(at);
                  if (editor !== null) ask(editor, note);
                  if (!isShown("details") || isFocus) setSheet("details");
                }}
                onPhoto={() => {
                  newNote.end();
                  if (!isShown("details") || isFocus) setSheet("details");
                }}
                onNotesMissing={(what) => {
                  setNotice(
                    { notes: NOTES_MISSING, tags: TAGS_MISSING, pictures: NOT_PASTED }[what],
                  );
                }}
                onReady={ready}
              />
              <NoteList
                {...{ printed: notes, current: place.note, tryAgain: notes.tryAgain }}
                onNumber={(note) => {
                  stay();
                  newNote.end();
                  jump(note);
                }}
              />
            </>
          )}
        </div>
        {!isWide && !isFocus && (
          <div className="tools-below">
            <Toolbar
              {...{ editor, editable, view, onStop: stop, onCite: cite }}
              onTag={tags.begin}
              onPhoto={beginPhoto}
            />
            <ViewSwitch view={view} onView={setView} />
          </div>
        )}
      </>
    );

  const state = <SaveState state={saving} reading={reading} />;
  return (
    <div className={`contents view-${view}`} onClickCapture={onLink}>
      <Layout
        menu
        account
        state={piece !== null && state}
        askBeforeSignOut={(go) => void signOut(go)}
        writing={writing}
        bar={
          isFocus ? (
            <FocusBar editable={editable} state={state} onStop={stop} onLeave={leaveFocus} />
          ) : isWide ? undefined : (
            <PhoneBar
              piece={id}
              title={piece === null ? "" : numbered({ title, number })}
              state={piece !== null && state}
              open={setSheet}
            >
              <UndoButtons editor={editor} editable={editable} />
            </PhoneBar>
          )
        }
      >
        <div ref={page} className="write">
          {isShown("chapters") && (
            <nav aria-label="Chapters" className="side" data-scrolls="" hidden={isFocus}>
              <div className="side-head">
                <h2>Chapters</h2>
                {hide("chapters")}
              </div>
              <div className="side-ways">
                <ToBook />
              </div>
              {list}
            </nav>
          )}
          <div className="write-page">{main}</div>
          {isShown("details") && piece !== null && (
            <section
              aria-label="Details"
              className="side side-details"
              hidden={isFocus}
              {...staying}
            >
              <div className="side-head">
                <h2>{detailsTitle}</h2>
                {hide("details")}
              </div>
              {panel}
              {comments}
              {toVersions}
              {!hasSize && size}
            </section>
          )}
        </div>
        {sheet === "chapters" && !fits.chapters && (
          <Dialog
            sheet
            title="Chapters"
            onClose={() => {
              setSheet(null);
            }}
          >
            <nav aria-label="Chapters" className="sheet-chapters">
              <div className="sheet-areas">
                <ToBook />
                {/* The bar of a phone has no links to the other parts. */}
                {!isWide && (
                  <>
                    <Link className="link link-tall" to="/sources">
                      Sources
                    </Link>
                    {may(role, "work in a chapter") && (
                      <>
                        <Link className="link link-tall" to="/people">
                          People and places
                        </Link>
                        <Link className="link link-tall" to="/export">
                          Export
                        </Link>
                      </>
                    )}
                    <Link className="link link-tall" to="/settings">
                      Settings
                    </Link>
                  </>
                )}
              </div>
              {list}
            </nav>
          </Dialog>
        )}
        {sheet === "details" && (!isShown("details") || isFocus) && piece !== null && (
          <Dialog
            sheet
            title={detailsTitle}
            onClose={() => {
              if (newNote.panel === null) setSheet(null);
              else backToText();
            }}
          >
            <div className="contents" {...staying}>
              {panel}
              {comments}
              {toVersions}
              {size}
            </div>
          </Dialog>
        )}
        {cites !== null && editor !== null && (
          <div className="contents" {...staying}>
            <CiteDialog {...{ editor, editable, to: cites.to, onClose: backToText }} />
          </div>
        )}
        {photos.dialog !== false && (
          <div className="contents" {...staying}>
            {photos.dialog}
          </div>
        )}
        {tags.dialog !== false && (
          <div className="contents" {...staying}>
            {tags.dialog}
          </div>
        )}
        {stripped !== undefined && (isFocus || !isShown("details")) && sheet === null && (
          <div className="contents" {...staying}>
            <MarkStrip key={stripped.id} mark={stripped} {...markActions} />
          </div>
        )}
        <p className="sr-only" role="status">
          {suggestions.said ||
            (isFocus && heard.length === 0 ? "Focus. Press Escape to leave it." : said)}
        </p>
        <SaidAloud state={saving} />
        <Trouble
          {...{ id, here: { ...here, openAgain } }}
          error={error ?? notice}
          clearError={() => {
            if (error === null) setNotice(null);
            else clearError();
          }}
        />
        {stuck !== null && (
          <NotSaved
            words={stuckWords(saving, stuck)}
            go={stuck.signsOut ? "Sign out" : "Go on"}
            onGo={stuck.go}
            onClose={() => {
              setStuck(null);
              goOnHere();
            }}
          />
        )}
      </Layout>
    </div>
  );
}

interface Stuck {
  go: () => void;
  signsOut: boolean;
  /** Whether only this window has them. */
  isAtRisk: boolean;
}

function stuckWords({ is }: State, { signsOut, isAtRisk }: Stuck): string {
  const refused = "The server did not accept them";
  if (is === "refused")
    return isAtRisk
      ? `${refused}, and this browser cannot keep them, so they are only in this window. Copy them first. If you go on, keep this window open.`
      : `${refused}. They are kept on this device, and are here again when you come back.`;
  if (!isAtRisk)
    return "They are kept on this device, and are sent the next time you sign in here.";
  return signsOut
    ? onlyInWindow
    : "This browser cannot keep them. If you go on, keep this window open until they are sent.";
}

function headingAt(live: Heading[] | null, id: string | null): Heading | null {
  if (live === null || id === null) return null;
  return live.flatMap((one) => [one, ...one.topics]).find((one) => one.id === id) ?? null;
}

/** Both are for the whole book, and not only for the chapter that is open. */
const ToBook = () => (
  <>
    <a className="link link-tall" href="/outline">
      Open outline
    </a>
    <a className="link link-tall find-link" href="/find">
      <Icon name="find" />
      Find in the book
    </a>
  </>
);

function SideButton(props: {
  piece: number;
  side: Side;
  shown: boolean;
  onPress: (side: Side, on: boolean) => void;
}) {
  const { piece, side, shown, onPress } = props;
  const word = shown ? "Hide" : "Show";
  const isDetails = side === "details" && !shown; // then what is in it names it
  return (
    <button
      type="button"
      className="tool tool-words"
      data-side={side}
      aria-label={isDetails ? undefined : `${word} ${side}`}
      title={shown ? undefined : `${word} ${side}`}
      onClick={() => {
        onPress(side, !shown);
      }}
    >
      <Icon name={side === "chapters" ? "left" : "details"} />
      {shown ? (
        word
      ) : (
        <span className="tool-name" aria-hidden={isDetails || undefined}>{`${word} ${side}`}</span>
      )}
      {isDetails && <DetailsName piece={piece} name="Show details" />}
    </button>
  );
}

/** On a phone there is room for one thing only: where the person is, and whether it is saved. */
function PhoneBar(props: {
  piece: number;
  title: string;
  state: ReactNode;
  open: (side: Side) => void;
  children: ReactNode;
}) {
  const { piece, title, state, open, children } = props;
  return (
    <div className="phone-bar">
      <button
        type="button"
        className="tool"
        aria-label="Chapters"
        onClick={() => {
          open("chapters");
        }}
      >
        <Icon name="menu" />
      </button>
      <div className="phone-bar-words">
        <b dir="auto">{title}</b>
        {state}
      </div>
      {children}
      <button
        type="button"
        className="tool"
        onClick={() => {
          open("details");
        }}
      >
        <Icon name="info" />
        <DetailsName piece={piece} name="Details" />
      </button>
    </div>
  );
}

function OpenElsewhere(props: { piece: PieceText; code: string; busy: boolean; take: () => void }) {
  const { piece, code, busy, take } = props;
  const { editing } = piece;
  const where = editing?.device ?? "another device or window";
  return (
    <Notice tone="attention">
      <p>
        {editing === null || editing.mine
          ? `This is open on ${where}. You can read it here, or go on writing here instead.`
          : `${editing.name ?? "Someone else"} has this open on ${where}. ${
              code === "still_writing" ? messageFor(code) : "You can read it here, or take over."
            }`}
      </p>
      <HeldWords />
      <Button kind="main" busy={busy} onClick={take}>
        Continue here
      </Button>
    </Notice>
  );
}

/** Told of in the offer of the words, which comes in a moment. */
const gone = new Set(["not_found", "not_allowed", "in_trash"]);

function takenBy(holder: PieceText["editing"]): string {
  if (holder === null) return "This was opened in another place.";
  const where = holder.device ?? "another device or window";
  return holder.mine
    ? `You went on writing on ${where}.`
    : `${holder.name ?? "Someone else"} went on writing on ${where}.`;
}

/** What went wrong, over the page, with what can be done. At most one thing at a time. */
function Trouble(props: {
  id: number;
  here: Omit<ReturnType<typeof useOpenPiece>, "openAgain"> & { openAgain: (take: boolean) => void };
  error: string | null;
  clearError: () => void;
}) {
  const { id, here, error, clearError } = props;
  const { saving, busy, back, holder, openAgain, forgetBack, retry } = here;
  const { is, code, kept, version, locked, ended } = saving;
  const { offers } = useNews();
  const offered = useOffered();
  const { state, askToSignIn } = useSession();
  const [warned, setWarned] = useState(false);
  const { restored, forgetRestored } = useRestored();
  const isPutOff = state.status === "in" && state.expired === "later";

  if (is === "moved" && locked) {
    const offer = offers.find((one) => one.version !== null && one.version.id === version?.id);
    return (
      <Float
        error={`${takenBy(holder)} ${
          version === null
            ? "What you typed here since is kept on this device, and goes to the earlier versions as soon as the server can be reached."
            : "What you typed here and was not saved is kept with the earlier versions."
        }`}
        news={null}
      >
        {version !== null && (
          <Button
            kind="main"
            busy={busy}
            onClick={() => {
              openAgain(true);
            }}
          >
            Continue here
          </Button>
        )}
        {offer !== undefined && <OfferButtons offer={offer} onMade={offered.onMade} />}
      </Float>
    );
  }
  if (locked && !ended && version === null && is !== "signed_out") {
    const what =
      is === "changed"
        ? "was changed in another place"
        : code === "in_trash"
          ? "was deleted in another place"
          : "is no longer there";
    const safe = kept ? "It is kept on this device" : "It is only in this window, so keep it open";
    return (
      <Float
        error={`This ${what}, so what you type here can no longer be saved in it. ${safe}, and it goes to the earlier versions as soon as the server can be reached.`}
        news={null}
      >
        {null}
      </Float>
    );
  }
  if (isPutOff)
    return (
      <Float
        error={`You are signed out, so nothing is saved now. ${
          kept ? "Your words are kept on this device." : "Keep this window open."
        }`}
        news={null}
      >
        <Button
          kind="main"
          onClick={() => {
            askToSignIn(true);
          }}
        >
          Sign in
        </Button>
      </Float>
    );
  if (is === "refused" && !locked && code !== null && !gone.has(code))
    return (
      <Float
        error={`${
          code === "bad_text" || code === "too_large"
            ? messageFor(code)
            : `The server did not accept this text, so it is not saved.${kept ? " Reload the page and try again." : ""}`
        } ${kept ? "Your words are kept on this device." : "Copy them first: they are only in this window."}`}
        news={null}
      >
        {!kept && <CopyAll here={here} />}
      </Float>
    );
  const own = offers.find((one) => one.version === null && one.piece === id);
  if (is === "refused" && ended && code !== null && !gone.has(code) && own !== undefined)
    return (
      <Float error={wordsFor(own, null)} news={null}>
        <OfferButtons offer={own} onMade={offered.onMade}>
          <Button
            busy={busy}
            onClick={() => {
              openAgain(false);
            }}
          >
            Show the text as it is now
          </Button>
        </OfferButtons>
      </Float>
    );
  if (offered.float !== null) return offered.float;
  if (error !== null)
    return (
      <Float error={error} news={null}>
        <Button onClick={clearError}>Close</Button>
      </Float>
    );
  if (!kept && !warned)
    return (
      <Float
        error="This browser cannot keep your words while they are not saved yet. Writing and saving still work, but keep this window open until it says that all changes are saved."
        news={null}
      >
        {is === "offline" && <Button onClick={retry}>Try again</Button>}
        <Button
          onClick={() => {
            setWarned(true);
          }}
        >
          Close
        </Button>
      </Float>
    );
  if (restored !== null)
    return <RestoredFloat piece={id} news={restored} onClose={forgetRestored} />;
  return (
    <Float
      error={null}
      news={back === null ? null : `Your unsent words from ${whenOf(back)} are back.`}
    >
      <Button onClick={forgetBack}>Close</Button>
    </Float>
  );
}

function CopyAll({ here: { opened } }: { here: Pick<ReturnType<typeof useOpenPiece>, "opened"> }) {
  const { user_key } = useMe();
  return (
    <>
      <Button
        onClick={() => {
          if (opened.is === "open") void copyWords(opened.desk.read(), user_key);
        }}
      >
        Copy the words
      </Button>
      <NotCopied />
    </>
  );
}

function Problem(props: { code: string; busy: boolean; forget: () => void; retry: () => void }) {
  const { code, busy, forget, retry } = props;
  const isGone = code === "not_found" || code === "in_trash";
  const forgetIt = useRef(forget);
  useEffect(() => {
    if (isGone) forgetIt.current();
  }, [isGone]);
  return (
    <div className="column">
      <Title>
        {code === "in_trash"
          ? "This is in the trash"
          : isGone
            ? "This is no longer there"
            : "This cannot be opened now"}
      </Title>
      <p>
        {code === "in_trash"
          ? "Put it back from the outline to write in it."
          : code === "cannot_show"
            ? "There is something in this text that this page cannot show. Nothing was changed. Reload the page, which may be out of date."
            : isGone
              ? "It may have been deleted, or it is now part of another chapter."
              : messageFor(code)}
      </p>
      <HeldWords />
      <div className="actions">
        {isGone ? (
          <ButtonLink kind="main" to="/outline">
            Open the outline
          </ButtonLink>
        ) : (
          <>
            <Button kind="main" busy={busy} onClick={retry}>
              Try again
            </Button>
            <ButtonLink to="/outline">Open the outline</ButtonLink>
          </>
        )}
      </div>
    </div>
  );
}
