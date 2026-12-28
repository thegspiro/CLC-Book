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
import { Navigate, useLocation, useNavigate, useParams } from "react-router";
import { messageFor } from "../messages";
import { useMe } from "../session";
import { Button, ButtonLink } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Float } from "../ui/Float";
import { Icon } from "../ui/Icon";
import { Layout } from "../ui/Layout";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";
import { useMedia } from "../useMedia";
import * as changes from "../writing/changes";
import { ChapterList } from "../writing/ChapterList";
import { setHeading } from "../writing/commands";
import { Editor } from "../writing/Editor";
import { forgetPlace, keepPlace, lastPlace } from "../writing/lastPlace";
import { useOutline } from "../writing/outline";
import { PageTitle } from "../writing/PageTitle";
import { usePanels, type Side } from "../writing/panels";
import { may } from "../writing/places";
import { countWords, headingsOf, positionOf, type Place } from "../writing/reading";
import { SaveState } from "../writing/SaveState";
import { SidePanel, useSettled, type About } from "../writing/SidePanel";
import { TextSize, Toolbar, UndoButtons } from "../writing/Toolbar";
import { everyPiece, findPiece, isPart, numbered, rowsOf, titled } from "../writing/tree";
import type { Heading, OutlineData, PieceText, Shelf } from "../writing/types";
import { useKeyboard } from "../writing/useKeyboard";
import { useOpenPiece } from "../writing/useOpenPiece";
import { NotFound } from "./NotFound";

/** "/" and "/write": the piece that was written in last on this device. */
export function LastPiece() {
  const last = lastPlace(useMe().user_key);
  return <Navigate to={last === null ? "/outline" : `/write/${last.piece}`} replace />;
}

export function Write() {
  const { pieceId = "" } = useParams();
  if (!/^[1-9]\d{0,9}$/.test(pieceId)) return <NotFound />;
  // Another piece is another screen, so that nothing of the one before is left on it.
  return <WritePiece key={pieceId} id={Number(pieceId)} />;
}

/** This long after a key, the lists beside the text follow it. */
const FOLLOW_MS = 150;

const chapterShelves: Shelf[] = ["front", "body", "back", "loose"];

/** The outline with the sections of the open piece as they are in its text now. */
function withLive(outline: OutlineData, id: number, live: Heading[], words: number): OutlineData {
  const put = <T extends OutlineData["body"][number]>(entry: T): T => {
    if (isPart(entry)) return { ...entry, chapters: entry.chapters.map(put) };
    return entry.id === id ? { ...entry, sections: live, words } : entry;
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
  const { opened, saving, busy, kept, openAgain, forgetKept, flush } = useOpenPiece(user_key, id);
  const navigate = useNavigate();
  const { hash } = useLocation();
  const [panels, showPanel] = usePanels(user_key);
  const [sheet, setSheet] = useState<Side | null>(null);
  const [editor, setEditor] = useState<TextEditor | null>(null);
  const [text, setText] = useState<Node | null>(null);
  const [place, setPlace] = useState<Place>({ heading_id: null, mark: null });
  const [unfolded, setUnfolded] = useState<ReadonlySet<number>>(() => new Set([id]));
  const [stuck, setStuck] = useState<(() => void) | null>(null);
  const isWide = useMedia("(width >= 48rem)");
  const fits: Record<Side, boolean> = { chapters: isWide, details: useMedia("(width >= 68rem)") };
  const hasFinger = useMedia("(any-pointer: coarse)");
  const page = useRef<HTMLDivElement>(null);
  const started = useRef<Element | null>(null);
  const pressed = useRef<Side | null>(null);
  useKeyboard();

  const piece =
    opened.is === "open" ? opened.desk.piece : opened.is === "elsewhere" ? opened.piece : null;
  const refused =
    saving.is === "failed" &&
    saving.final &&
    saving.code !== "bad_text" &&
    saving.code !== "too_large";
  const editable = opened.is === "open" && !refused && may(role, "work in a chapter");

  // --- what the text says, shortly after it changed

  const follow = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef<TextEditor | null>(null);
  const settleText = () => {
    clearTimeout(follow.current);
    follow.current = undefined;
    const now = latest.current;
    if (now === null || now.isDestroyed) return;
    setText(now.state.doc);
    if (opened.is === "open")
      keepPlace(user_key, { piece: id, position: now.state.selection.head });
  };
  const settle = useRef(settleText);
  useLayoutEffect(() => {
    settle.current = settleText;
  });
  const soon = () => {
    follow.current ??= setTimeout(() => {
      settle.current();
    }, FOLLOW_MS);
  };
  useEffect(() => {
    const hide = () => {
      settle.current();
    };
    window.addEventListener("pagehide", hide);
    return () => {
      window.removeEventListener("pagehide", hide);
      hide();
    };
  }, []);

  const live = useMemo(() => (text === null ? null : headingsOf(text)), [text]);
  const words = text === null ? (piece?.words ?? 0) : countWords(text);

  // --- going to a place

  const jump = (heading: string | null, focus = !hasFinger) => {
    if (editor === null) return;
    const { doc, tr } = editor.state;
    const at = heading === null ? 0 : positionOf(doc, heading);
    if (at === null) return;
    editor.view.dispatch(tr.setSelection(TextSelection.near(doc.resolve(at + 1))));
    if (focus) editor.view.focus();
    const target = heading === null ? null : editor.view.nodeDOM(at);
    if (target instanceof Element) target.scrollIntoView({ block: "start" });
    else window.scrollTo(0, 0);
  };

  /** Once, when the text is there: to the place asked for, or where it was left. */
  const arrive = (made: TextEditor) => {
    const { doc, tr } = made.state;
    const asked = hash === "" ? null : positionOf(doc, hash.slice(1));
    const last = lastPlace(user_key);
    let at = asked === null ? 0 : asked + 1;
    if (asked === null && last?.piece === id) at = Math.min(last.position, doc.content.size);
    made.view.dispatch(tr.setSelection(TextSelection.near(doc.resolve(at))));
    // Whoever has gone somewhere else while it was opening stays there.
    const active = document.activeElement;
    if (active === null || active === document.body || active === started.current) {
      if (hasFinger) page.current?.querySelector("h1")?.focus({ preventScroll: true });
      else made.view.dom.focus({ preventScroll: true });
    }
    window.scrollTo(0, 0);
    if (at <= 1) return;
    const { node } = made.view.domAtPos(made.state.selection.head);
    const target = node instanceof Element ? node : node.parentElement;
    target?.scrollIntoView({ block: asked === null ? "center" : "start" });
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
    latest.current = made;
    setEditor(made);
    if (made === null) return;
    setText(made.state.doc);
    arrived.current(made);
  });
  // So that opening it again leads to where it was left, and not to the section of the link.
  const isThere = editor !== null;
  useEffect(() => {
    if (isThere && hash !== "") void navigate(`/write/${id}`, { replace: true });
  }, [isThere, hash, id, navigate]);

  // --- leaving, only when nothing is lost by it

  const leave = (go: () => void) => {
    void flush().then((saved) => {
      if (saved) go();
      else setStuck(() => go);
    });
  };
  const onLink = (event: MouseEvent) => {
    const link = event.target instanceof Element ? event.target.closest("a") : null;
    if (link === null || link.target !== "" || link.origin !== location.origin) return;
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    event.preventDefault();
    event.stopPropagation();
    const { pathname, hash: section } = link;
    setSheet(null);
    if (pathname === `/write/${id}`) {
      // After the sheet has given the focus back.
      setTimeout(() => {
        jump(section === "" ? null : section.slice(1));
      });
      return;
    }
    leave(() => void navigate(pathname + section));
  };

  // --- the lists beside the text

  const now = useMemo(
    () => (outline === null || live === null ? outline : withLive(outline, id, live, words)),
    [outline, live, words, id],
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
  const rowsNow = useRef(freshRows);
  useLayoutEffect(() => {
    rowsNow.current = freshRows;
  });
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
  useEffect(() => {
    const ask = (event: BeforeUnloadEvent) => {
      if (drafts.notes.has(`${id}`)) event.preventDefault();
    };
    window.addEventListener("beforeunload", ask);
    return () => {
      window.removeEventListener("beforeunload", ask);
    };
  }, [drafts, id]);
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
  const detailsTitle = { 0: `This ${kind}`, 1: "This section", 2: "This topic" }[
    heading?.level ?? 0
  ];

  // --- the screen

  const list = <ChapterList rows={rows} current={current} piece={id} onFold={onFold} />;
  const panel = piece !== null && (
    <SidePanel
      about={about}
      editable={editable}
      onStatus={(status) => {
        if (heading === null) void change(changes.setStatus(item, title, status));
        else if (editor !== null) setHeading(editor, heading.id, { status });
      }}
      onNote={(words) => {
        if (heading === null) {
          drafts.notes.set(`${id}`, words);
          drafts.sending.add(`${id}`);
          note.later(words);
        } else if (editor !== null) setHeading(editor, heading.id, { note: words });
      }}
    />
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
  const isShown = (side: Side) => fits[side] && panels[side];
  const hide = (side: Side) => <SideButton side={side} shown onPress={toggle} />;
  const bringBack = (side: Side) =>
    !isShown(side) && <SideButton side={side} shown={false} onPress={toggle} />;
  const reading = opened.is === "elsewhere" || refused;

  let main: ReactNode;
  if (opened.is === "problem")
    main = (
      <Problem
        code={opened.code}
        forget={() => {
          forgetPlace(user_key, id);
        }}
        retry={() => void openAgain(false)}
        busy={busy}
      />
    );
  else
    main = (
      <>
        {isWide && (
          <div className="tools">
            {bringBack("chapters")}
            <Toolbar editor={editor} editable={editable} />
            {hasFinger && <UndoButtons editor={editor} editable={editable} />}
            <TextSize />
            {bringBack("details")}
          </div>
        )}
        <div className="paper">
          {opened.is === "elsewhere" && (
            <OpenElsewhere
              piece={opened.piece}
              code={opened.code}
              busy={busy}
              take={() => void openAgain(true)}
            />
          )}
          {piece === null ? (
            <p className="loading" role="status">
              Opening the page
            </p>
          ) : (
            <>
              <PageTitle
                title={title}
                editable={may(role, "work in a chapter") && opened.is === "open"}
                kind={kind}
                onRename={(words) => void change(changes.rename(item, words))}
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
                onChange={(doc) => {
                  if (opened.is === "open") opened.desk.changed(() => doc.toJSON() as object);
                  soon();
                }}
                onPlace={(next) => {
                  setPlace(next);
                  soon();
                }}
                onReady={ready}
              />
            </>
          )}
        </div>
        {!isWide && (
          <div className="tools-below">
            <Toolbar editor={editor} editable={editable} />
          </div>
        )}
      </>
    );

  const state = <SaveState state={saving} reading={reading} />;
  return (
    <div className="contents" onClickCapture={onLink}>
      <Layout
        menu
        account
        state={piece !== null && state}
        askBeforeSignOut={leave}
        bar={
          isWide ? undefined : (
            <PhoneBar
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
            <nav aria-label="Chapters" className="side" data-scrolls="">
              <div className="side-head">
                <h2>Chapters</h2>
                {hide("chapters")}
              </div>
              <ToOutline />
              {list}
            </nav>
          )}
          <div className="write-page">{main}</div>
          {isShown("details") && piece !== null && (
            <section aria-label="Details" className="side side-details">
              <div className="side-head">
                <h2>{detailsTitle}</h2>
                {hide("details")}
              </div>
              {panel}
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
              <ToOutline />
              {list}
              {!isWide && <ButtonLink to="/settings">Settings</ButtonLink>}
            </nav>
          </Dialog>
        )}
        {sheet === "details" && !fits.details && piece !== null && (
          <Dialog
            sheet
            title={detailsTitle}
            onClose={() => {
              setSheet(null);
            }}
          >
            {panel}
            {!isWide && (
              <div className="about-line">
                <span>Text size</span>
                <TextSize />
              </div>
            )}
          </Dialog>
        )}
        <Trouble
          {...{ saving, busy, kept, error, refused }}
          again={() => void flush()}
          reopen={(take) => void openAgain(take)}
          close={() => {
            clearError();
            forgetKept();
          }}
        />
        {stuck !== null && (
          <Dialog
            title="Your last words are not saved"
            onClose={() => {
              setStuck(null);
            }}
          >
            <p>
              They are still in this window, and are sent as soon as that is possible. If you go on,
              keep this window open until then.
            </p>
            <div className="actions">
              <Button
                onClick={() => {
                  setStuck(null);
                  stuck();
                }}
              >
                Go on
              </Button>
              <Button
                kind="main"
                data-focus=""
                onClick={() => {
                  setStuck(null);
                }}
              >
                Stay here
              </Button>
            </div>
          </Dialog>
        )}
      </Layout>
    </div>
  );
}

function headingAt(live: Heading[] | null, id: string | null): Heading | null {
  if (live === null || id === null) return null;
  return live.flatMap((one) => [one, ...one.topics]).find((one) => one.id === id) ?? null;
}

const ToOutline = () => (
  <a className="link link-tall" href="/outline">
    Open outline
  </a>
);

function SideButton(props: {
  side: Side;
  shown: boolean;
  onPress: (side: Side, on: boolean) => void;
}) {
  const { side, shown, onPress } = props;
  const word = shown ? "Hide" : "Show";
  return (
    <button
      type="button"
      className="tool tool-words"
      data-side={side}
      aria-label={`${word} ${side}`}
      title={shown ? undefined : `${word} ${side}`}
      onClick={() => {
        onPress(side, !shown);
      }}
    >
      <Icon name={side === "chapters" ? "left" : "details"} />
      {shown ? word : <span className="tool-name">{`${word} ${side}`}</span>}
    </button>
  );
}

/** On a phone there is room for one thing only: where the person is, and whether it is saved. */
function PhoneBar(props: {
  title: string;
  state: ReactNode;
  open: (side: Side) => void;
  children: ReactNode;
}) {
  const { title, state, open, children } = props;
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
        aria-label="Details"
        onClick={() => {
          open("details");
        }}
      >
        <Icon name="info" />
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
      <Button kind="main" busy={busy} onClick={take}>
        Continue here
      </Button>
    </Notice>
  );
}

/** What went wrong, over the page, with what can be done. At most one thing at a time. */
function Trouble(props: {
  saving: ReturnType<typeof useOpenPiece>["saving"];
  refused: boolean;
  busy: boolean;
  kept: boolean;
  error: string | null;
  again: () => void;
  reopen: (take: boolean) => void;
  close: () => void;
}) {
  const { saving, refused, busy, kept, error, again, reopen, close } = props;
  if (saving.is === "failed") {
    const { code } = saving;
    const isElsewhere = code === "moved_elsewhere";
    const words: Record<string, string> = {
      not_signed_in:
        "You were signed out. Your words are still here: sign in in another window, then try again.",
      moved_elsewhere:
        "This has been opened in another place, so what is typed here is no longer saved.",
      changed_since:
        "This was changed in another place since you opened it, so what is typed here is no longer saved.",
      in_trash: "This was deleted in another place, so what is typed here is no longer saved.",
      not_found: "This is no longer there, so your last words are only in this window. Copy them.",
    };
    const offline = code === "offline" ? " Your words stay here and are sent when it can be." : "";
    return (
      <Float error={`${words[code] ?? messageFor(code)}${offline}`} news={null}>
        {!refused && code !== "bad_text" && code !== "too_large" && (
          <Button busy={busy} onClick={again}>
            Try again
          </Button>
        )}
        {code === "not_signed_in" && (
          <a className="button button-plain" href="/" target="_blank" rel="noreferrer">
            Sign in
          </a>
        )}
        {refused && code !== "not_found" && code !== "in_trash" && (
          <Button
            busy={busy}
            onClick={() => {
              reopen(isElsewhere);
            }}
          >
            {isElsewhere ? "Continue here" : "Open it as it is now"}
          </Button>
        )}
      </Float>
    );
  }
  return (
    <Float
      error={error}
      news={kept ? "What could not be saved is kept with the earlier versions of this." : null}
    >
      <Button onClick={close}>Close</Button>
    </Float>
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
