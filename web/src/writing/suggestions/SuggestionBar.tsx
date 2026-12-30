/**
 * Over the text in the Editing view: one suggested change after another, to accept or reject. It
 * keeps the focus on the button that was pressed, so that the same key goes through all of them.
 */

import type { Editor } from "@tiptap/core";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";
import { flushSync } from "react-dom";
import { Link } from "react-router";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { Icon } from "../../ui/Icon";
import { Menu } from "../../ui/Menu";
import type { BookMarks } from "../bookMarks";
import { count, counted } from "../words";
import { accept, acceptAll, reject, rejectAll, takesNote } from "./decide";
import { choose, currentIn, elementsOf, isChosen } from "./look";
import { suggestionsIn } from "./suggestion";
import { tellOf, type Told } from "./told";

type How = "accept" | "reject";
const words = { accept: "Accept", reject: "Reject" } as const;
const done = { accept: "Accepted", reject: "Rejected" } as const;
const NONE_LEFT = "No more suggested changes in this chapter";

/** At the end of an address: to the first of them, whichever it is. No id is as short. */
export const FIRST_SUGGESTED = "suggested";

/** What the text says of them, as one string, so that a letter typed elsewhere changes nothing. */
function useOf(editor: Editor | null, read: (editor: Editor) => string): string {
  const subscribe = useCallback(
    (tell: () => void) => {
      editor?.on("transaction", tell);
      return () => void editor?.off("transaction", tell);
    },
    [editor],
  );
  return useSyncExternalStore(subscribe, () =>
    editor === null || editor.isDestroyed ? "" : read(editor),
  );
}

interface Now {
  id: string;
  at: number;
  all: number;
  note: number | null;
  by: string;
  told: Told[];
  /** Whether nothing would be left of its footnote. */
  takesNote: boolean;
}

function nowIn(editor: Editor): Now | null {
  const all = suggestionsIn(editor.state.doc);
  const one = currentIn(editor.state);
  if (one === null) return null;
  return {
    ...{ id: one.id, at: all.indexOf(one) + 1, all: all.length, note: one.note, by: one.by },
    ...{ told: tellOf(one), takesNote: takesNote(editor, one) },
  };
}

const headOf = ({ at, all }: Now) => `Suggested change ${count(at)} of ${count(all)}`;

/** As it is said to those who do not see the bar. */
const spokenOf = (now: Now) =>
  [
    `${headOf(now)}.`,
    ...(now.note === null ? [] : [`In footnote ${now.note}.`]),
    now.told.map(({ text }) => text).join(""),
  ].join(" ");

/**
 * Whether there is a bar, for the screen around it. `isShown`: the text can be changed, and is in
 * the view that shows suggested changes.
 */
export function useSuggestions(editor: Editor | null, isShown: boolean) {
  const has = useOf(editor, ({ state }) => (suggestionsIn(state.doc).length > 0 ? "some" : ""));
  const hasSome = isShown && has !== "";
  /** Whoever has got to the end is told so, but not whoever opens a chapter without any. */
  const [had, setHad] = useState(false);
  if (hasSome && !had) setHad(true);
  if (!isShown && had) setHad(false);
  const [said, setSaid] = useState("");
  useEffect(() => {
    // The next thing that the person does in the text has its own to say.
    const forget = ({
      transaction: tr,
    }: {
      transaction: { docChanged: boolean; selectionSet: boolean };
    }) => {
      if (tr.docChanged || tr.selectionSet) setSaid("");
    };
    editor?.on("transaction", forget);
    return () => void editor?.off("transaction", forget);
  }, [editor]);
  return {
    isShown: hasSome || (isShown && had),
    isDone: isShown && had && !hasSome,
    said: isShown ? said : "",
    say: setSaid,
    close: () => {
      setHad(false);
    },
  };
}

/** Scrolls so that the current one is between what covers the page above and below it. */
function reveal(editor: Editor, bar: HTMLElement | null): void {
  const seen = elementsOf(editor)
    .map((one) => one.getBoundingClientRect())
    .filter(({ width, height }) => width > 0 && height > 0);
  if (seen.length === 0) return;
  const top = Math.min(...seen.map((one) => one.top));
  const bottom = Math.max(...seen.map((one) => one.bottom));
  const under = document.querySelector(".tools-below")?.getBoundingClientRect().top;
  const from = bar?.getBoundingClientRect().bottom ?? 0;
  const to = under ?? window.innerHeight;
  const line = 28;
  if (top >= from + line && bottom <= to - line) return;
  // With what comes after it still to be read, and all of it if there is room.
  const above = Math.max(line, Math.min((to - from) / 3, to - from - line - (bottom - top)));
  window.scrollBy(0, top - from - above);
}

/** Whether it is out of sight, above or below. */
const isAway = (editor: Editor, bar: HTMLElement | null) => {
  const from = bar?.getBoundingClientRect().bottom ?? 0;
  const seen = elementsOf(editor)
    .map((one) => one.getBoundingClientRect())
    .filter(({ width }) => width > 0);
  return seen.length > 0 && seen.every((one) => one.top < from || one.bottom > window.innerHeight);
};

/** Tells the rest of the page how high it is, as what is scrolled to stays clear of it. */
function useHeight(box: React.RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null) return;
    const { style } = document.documentElement;
    const measure = () => {
      style.setProperty("--suggesting", `${element.offsetHeight}px`);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => {
      observer.disconnect();
      style.removeProperty("--suggesting");
    };
  }, [box]);
}

const NO_ROOM = "This footnote has no room for the new words. Make it shorter first.";

export function SuggestionBar(props: {
  editor: Editor;
  of: ReturnType<typeof useSuggestions>;
  book: BookMarks;
  /** Back to the text. */
  onLeave: () => void;
}) {
  const { editor, of, book, onLeave } = props;
  const box = useRef<HTMLElement>(null);
  const [asking, setAsking] = useState<How | null>(null);
  /** The one for which there was no room. */
  const [refused, setRefused] = useState<string | null>(null);
  const now = JSON.parse(
    useOf(editor, (one) => JSON.stringify(nowIn(one))) || "null",
  ) as Now | null;
  useHeight(box);

  /** Does it, and goes to what is current then. The focus stays in the bar if it was there. */
  const act = (work: () => string) => {
    const active = document.activeElement;
    const hadFocus = active === document.body || box.current?.contains(active) === true;
    flushSync(() => {
      const said = work();
      const next = nowIn(editor);
      of.say(`${said} ${next === null ? NONE_LEFT : spokenOf(next)}`.trim());
    });
    if (hadFocus && box.current?.contains(document.activeElement) !== true)
      box.current?.querySelector<HTMLElement>("[data-first]")?.focus({ preventScroll: true });
    reveal(editor, box.current);
  };
  const decide = (how: How) => {
    if (now === null) return;
    act(() => {
      const isDone = (how === "accept" ? accept : reject)(editor, now.id);
      setRefused(isDone ? null : now.id);
      return isDone ? `${done[how]}.` : NO_ROOM;
    });
  };
  const decideAll = (how: How) => {
    // The question goes first, and gives the focus back to the bar.
    flushSync(() => {
      setAsking(null);
    });
    act(() => {
      const made = (how === "accept" ? acceptAll : rejectAll)(editor);
      const left = suggestionsIn(editor.state.doc).length;
      return [
        `${done[how]} ${counted(made, "suggested change")}.`,
        ...(left > 0
          ? [`${counted(left, "is", "are")} left, for want of room in a footnote.`]
          : []),
      ].join(" ");
    });
  };
  const go = (step: 1 | -1) => {
    const all = suggestionsIn(editor.state.doc);
    const at = all.findIndex(({ id }) => id === now?.id);
    // The first press shows the next one after the cursor, if that was out of sight.
    const isHere = isChosen(editor.state) || step === -1 || !isAway(editor, box.current);
    const next = all.at((at + (isHere ? step : 0)) % all.length);
    if (next === undefined) return;
    act(() => {
      choose(editor, next.id);
      return "";
    });
  };
  /** The keys of Undo work here as in the text, for whoever goes through them with the keys. */
  const onKeyDown = (event: KeyboardEvent) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || asking !== null) return;
    const letter = event.key.toLowerCase();
    if (letter !== "z" && letter !== "y") return;
    event.preventDefault();
    const isRedo = letter === "y" || event.shiftKey;
    act(() => {
      const isDone = isRedo ? editor.commands.redo() : editor.commands.undo();
      return isDone ? (isRedo ? "Done again." : "Undone.") : "";
    });
  };

  const next = book.nextSuggested;
  return (
    <section
      ref={box}
      aria-label="Suggested changes"
      className={now === null ? "suggesting suggesting-done" : "suggesting"}
      onKeyDown={onKeyDown}
    >
      {now === null ? (
        <>
          <p className="suggesting-words">
            <b tabIndex={-1} data-first="">
              {NONE_LEFT}
            </b>
            {next !== null ? (
              <Link className="link" to={`/write/${next.piece_id}#${FIRST_SUGGESTED}`}>
                {`More in ${next.title}`}
              </Link>
            ) : (
              book.state === "done" && <span className="quiet">None are left in the book</span>
            )}
          </p>
          <button
            type="button"
            className="tool"
            aria-label="Close"
            onClick={() => {
              flushSync(of.close);
              onLeave();
            }}
          >
            <Icon name="close" />
          </button>
        </>
      ) : (
        <>
          <div className="suggesting-words">
            <p className="suggesting-head">
              <b>{headOf(now)}</b>
              {now.note !== null && <span>{`In footnote ${now.note}`}</span>}
              {now.by !== "" && (
                <span className="quiet" dir="auto">
                  {`Suggested by ${now.by}`}
                </span>
              )}
            </p>
            <p className="suggesting-change">
              {now.told.map(({ text, is }, index) =>
                is === "gone" ? (
                  <del key={index}>{text}</del>
                ) : is === "new" ? (
                  <ins key={index}>{text}</ins>
                ) : (
                  <span key={index}>{text}</span>
                ),
              )}
              {now.takesNote && <span className="quiet"> Accepting takes the footnote out.</span>}
            </p>
            {refused === now.id && (
              <p role="alert" className="field-error">
                {NO_ROOM}
              </p>
            )}
          </div>
          <div className="suggesting-buttons">
            <Button
              onClick={() => {
                go(-1);
              }}
            >
              Previous
            </Button>
            <Button
              onClick={() => {
                go(1);
              }}
            >
              Next
            </Button>
            <Button
              kind="main"
              data-first=""
              onClick={() => {
                decide("accept");
              }}
            >
              Accept
            </Button>
            <Button
              onClick={() => {
                decide("reject");
              }}
            >
              Reject
            </Button>
            <Menu
              label="More for suggested changes"
              className="tool"
              items={() => [
                (["accept", "reject"] as const).map((how) => ({
                  label: `${words[how]} all`,
                  about: `The ${counted(now.all, "suggested change")} in this chapter`,
                  onSelect: () => {
                    setAsking(how);
                  },
                })),
              ]}
            >
              <Icon name="more" />
            </Menu>
          </div>
        </>
      )}
      {asking !== null && now !== null && (
        <Dialog
          title={`${words[asking]} ${counted(now.all, "suggested change")}?`}
          onClose={() => {
            setAsking(null);
          }}
        >
          <p>
            {asking === "accept"
              ? "The new words take the place of the old ones in all of this chapter."
              : "The text of this chapter stays as it is, and the suggested words go."}{" "}
            You can undo it.
          </p>
          <div className="actions">
            <Button
              onClick={() => {
                setAsking(null);
              }}
            >
              Cancel
            </Button>
            <Button
              kind="main"
              onClick={() => {
                decideAll(asking);
              }}
            >
              {`${words[asking]} all`}
            </Button>
          </div>
        </Dialog>
      )}
    </section>
  );
}
