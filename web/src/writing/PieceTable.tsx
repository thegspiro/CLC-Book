import { isInWord } from "../held";
import {
  memo,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Link } from "react-router";
import { messages } from "../messages";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Menu, type MenuItem } from "../ui/Menu";
import { isTooLong, tidy } from "./title";
import { addressOf, type Row } from "./tree";
import type { Status } from "./types";
import { count, counted, kindOf, nameOfRow, statuses } from "./words";

/** What the rows can ask for. It stays the same object, so that a row is drawn only when it changes. */
export interface RowActions {
  menu: (row: Row, rename: () => void) => MenuItem[][];
  rename: (row: Row, title: string) => void;
  setStatus: (row: Row, status: Status) => void;
  moveTo: (row: Row) => void;
  fold: (row: Row) => void;
  openNote: (row: Row) => void;
  /** Gone from the screen when it is saved, or when `text` is null. */
  closeNote: (row: Row, text: string | null) => Promise<void>;
  /** What was typed and not saved yet. */
  draft: (row: Row, of: Draft) => string | undefined;
  /** Null when it is saved, or not wanted. */
  keepDraft: (row: Row, of: Draft, text: string | null) => void;
  /** Whether the note of this row was asked for just now, and so gets the focus. Once. */
  isAskedFor: (row: Row) => boolean;
}

type Draft = "notes" | "titles";

export interface RowLook {
  /** Whether its title, status, and note can be changed, and whether it can go elsewhere. */
  edit: boolean;
  moveTo: boolean;
  /** Whether there is a handle to drag it by. */
  handle: boolean;
  /** The one that was changed last. */
  now: boolean;
  dragged: boolean;
  into: boolean;
  line: string | null;
  noteOpen: boolean;
  /** What is being done to it, or to what it belongs to (""), until the server has answered. */
  waiting: string | null;
}

/** Where in a field someone was typing whose row has just left the page. */
let typing: { of: Draft; text: string; start: number | null; end: number | null } | null = null;

/** Goes on in the same place if the row comes back elsewhere in the same moment. */
function useKeptTyping(of: Draft) {
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const element = field.current;
    if (element === null) return;
    if (typing?.of === of && typing.text === element.value) {
      element.focus({ preventScroll: true });
      element.setSelectionRange(typing.start, typing.end);
      typing = null;
    }
    return () => {
      if (document.activeElement !== element) return;
      const { value: text, selectionStart: start, selectionEnd: end } = element;
      typing = { of, text, start, end };
      queueMicrotask(() => {
        typing = null;
      });
    };
  }, [of]);
  return field;
}

export function PieceTable(props: {
  name: string;
  /** In the first column's heading. */
  tools?: ReactNode;
  /** Whether the headings of the columns are seen, or only heard. */
  headings?: boolean;
  rows: Row[];
  look: (row: Row) => RowLook;
  actions: RowActions;
}) {
  const { name, tools, headings = false, rows, look, actions } = props;
  // The roles are written out, since the layout is not that of a table and browsers would
  // otherwise no longer call it one.
  return (
    <table role="table" aria-label={name} className="pieces">
      <thead role="rowgroup" className={headings ? undefined : "sr-only"}>
        <tr role="row" className="row row-head">
          <th role="columnheader" scope="col" className="cell-piece">
            <span>Piece</span>
            {tools}
          </th>
          <th role="columnheader" scope="col" className="cell-status">
            Status
          </th>
          <th role="columnheader" scope="col" className="cell-words">
            Words
          </th>
          <th role="columnheader" scope="col" className="cell-move">
            Move
          </th>
        </tr>
      </thead>
      <tbody role="rowgroup">
        {rows.map((row) => (
          <PieceRow key={row.key} row={row} {...look(row)} actions={actions} />
        ))}
      </tbody>
    </table>
  );
}

type RowProps = RowLook & { row: Row; actions: RowActions };

const same = (a: RowProps, b: RowProps) =>
  Object.entries(a).every(([name, value]) =>
    name === "row"
      ? JSON.stringify(value) === JSON.stringify(b.row)
      : value === b[name as keyof RowProps],
  );

const PieceRow = memo(function PieceRow(props: RowProps) {
  const { row, actions, edit, moveTo, handle, now, dragged, into, line, noteOpen, waiting } = props;
  const [renaming, setRenaming] = useState(() => actions.draft(row, "titles") !== undefined);
  const off = waiting !== null;
  const refocus = useRef(false);
  const titleLink = useRef<HTMLAnchorElement & HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (renaming || !refocus.current) return;
    refocus.current = false;
    titleLink.current?.focus();
  }, [renaming]);
  const name = nameOfRow(row);
  const looks = [
    ...["row", `row-${row.type}`, `depth-${row.depth}`],
    now && "row-now",
    dragged && "row-dragged",
    into && "row-into",
    off && "row-waiting",
    line,
  ];
  // The number is said before it, with the kind.
  const title = (
    <>
      {row.number !== null && <span aria-hidden="true">{row.number}. </span>}
      <span className="row-title" dir="auto">
        {name}
      </span>
    </>
  );
  const startRename = () => {
    if (!off) setRenaming(true);
  };
  return (
    <>
      <tr role="row" tabIndex={-1} data-key={row.key} className={looks.filter(Boolean).join(" ")}>
        <th role="rowheader" scope="row" className="cell-piece">
          {handle && (
            <span className="handle" draggable={!off} title="Drag to move" aria-hidden="true">
              <Icon name="handle" />
            </span>
          )}
          {renaming ? (
            <Rename
              row={row}
              actions={actions}
              done={(title, byKey) => {
                setRenaming(false);
                refocus.current = byKey;
                if (title !== null) actions.rename(row, title);
              }}
            />
          ) : (
            <span className="title-line">
              <span className="sr-only">
                {kindOf(row)}
                {row.number !== null && ` ${row.number}`}:{" "}
              </span>
              {row.type !== "part" ? (
                <Link
                  ref={titleLink}
                  to={addressOf(row.item)}
                  className="title-button"
                  data-part="title"
                  draggable={false}
                  aria-disabled={off || undefined}
                  onClick={(event) => {
                    if (off) event.preventDefault();
                  }}
                >
                  {title}
                </Link>
              ) : edit ? (
                <button
                  ref={titleLink}
                  type="button"
                  className="title-button"
                  data-part="title"
                  aria-disabled={off || undefined}
                  aria-describedby="rename-hint"
                  onClick={startRename}
                >
                  {title}
                </button>
              ) : (
                <span className="title-button">{title}</span>
              )}
              {row.sections > 0 && (
                <button
                  type="button"
                  className="row-tool"
                  data-part="fold"
                  aria-expanded={!row.folded}
                  aria-label={
                    row.folded
                      ? `${counted(row.sections, "section")} in ${name}`
                      : `Sections in ${name}`
                  }
                  onClick={() => {
                    actions.fold(row);
                  }}
                >
                  <Icon name={row.folded ? "right" : "down"} />
                  {row.folded && counted(row.sections, "section")}
                </button>
              )}
              {row.note !== "" && !noteOpen && (
                <button
                  type="button"
                  className="row-tool"
                  data-part="note"
                  aria-label={`Note for ${name}`}
                  onClick={() => {
                    actions.openNote(row);
                  }}
                >
                  <Icon name="note" />
                  Note
                </button>
              )}
              {waiting !== null && waiting !== "" && (
                <span className="row-waiting-words">{waiting}…</span>
              )}
            </span>
          )}
        </th>
        <td role="cell" className="cell-status">
          {(row.type === "piece" || row.type === "section") &&
            (edit ? (
              <StatusChoice row={row} name={name} off={off} set={actions.setStatus} />
            ) : (
              <span>{statuses[row.status]}</span>
            ))}
          {row.comeBack > 0 && (
            <span className="come-back">
              <Icon name="flag" />
              {count(row.comeBack)} to come back to
            </span>
          )}
        </td>
        <td role="cell" className="cell-words">
          {row.type !== "part" && (
            <>
              {count(row.words)}
              <span className="phone-only"> {row.words === 1 ? "word" : "words"}</span>
            </>
          )}
        </td>
        <td role="cell" className="cell-move">
          {moveTo && (
            <button
              type="button"
              className="link-button"
              data-part="move"
              aria-disabled={off || undefined}
              onClick={() => {
                if (!off) actions.moveTo(row);
              }}
            >
              Move to <span className="sr-only">another place: {name}</span>
            </button>
          )}
          {edit && (
            <Menu
              label={`More for ${name}`}
              className="more"
              part="menu"
              off={off}
              items={() => actions.menu(row, startRename)}
            >
              <Icon name="more" />
            </Menu>
          )}
        </td>
      </tr>
      {noteOpen && <Note row={row} off={off} actions={actions} />}
    </>
  );
}, same);

/** After the last key, this long until the choice counts as made. */
const SETTLED_MS = 700;

function StatusChoice(props: {
  row: Row;
  name: string;
  off: boolean;
  set: (row: Row, status: Status) => void;
}) {
  const { row, name, off, set } = props;
  // On some devices the arrow keys choose at once, passing the ones between.
  const [passing, setPassing] = useState<Status | null>(null);
  const byKey = useRef(false);
  const settle = () => {
    if (passing === null) return;
    setPassing(null);
    if (passing !== row.status) set(row, passing);
  };
  const latest = useRef(settle);
  useLayoutEffect(() => {
    latest.current = settle;
  });
  useEffect(() => {
    if (passing === null) return;
    const timer = setTimeout(() => {
      latest.current();
    }, SETTLED_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [passing]);
  useEffect(
    () => () => {
      latest.current(); // the row has gone, but not what was chosen for it
    },
    [],
  );
  const shown = passing ?? row.status;
  return (
    <span className="status">
      <select
        className={`status-${shown}`}
        aria-label={`Status of ${name}`}
        disabled={off}
        value={shown}
        onPointerDown={() => {
          byKey.current = false;
        }}
        onKeyDown={(event) => {
          byKey.current = true;
          if (event.key === "Enter") settle();
        }}
        onBlur={settle}
        onChange={(event) => {
          const status = event.target.value as Status;
          if (byKey.current) setPassing(status);
          else set(row, status);
        }}
      >
        {Object.entries(statuses).map(([status, words]) => (
          <option key={status} value={status}>
            {words}
          </option>
        ))}
      </select>
      <Icon name="down" />
    </span>
  );
}

/**
 * `done` gets null when nothing is to be saved, and whether a key ended it, after which the
 * focus belongs on the title. After a press elsewhere it is already where it should be.
 */
function Rename(props: {
  row: Row;
  actions: RowActions;
  done: (title: string | null, byKey: boolean) => void;
}) {
  const { row, actions, done } = props;
  const [draft] = useState(() => actions.draft(row, "titles"));
  const [title, setTitle] = useState(draft ?? row.title);
  const field = useKeptTyping("titles");
  const [error, setError] = useState(false);
  const ended = useRef(false);
  // When it is asked for, with all of it selected, so that typing replaces it.
  useLayoutEffect(() => {
    if (draft !== undefined) return;
    field.current?.focus();
    field.current?.select();
  }, [draft, field]);
  const end = (save: boolean, byKey: boolean) => {
    if (ended.current) return;
    const words = tidy(title);
    if (save && isTooLong(words)) {
      setError(true);
      return;
    }
    ended.current = true;
    actions.keepDraft(row, "titles", null);
    done(save && words !== "" && words !== row.title ? words : null, byKey);
  };
  return (
    <span className="rename">
      <input
        ref={field}
        dir="auto"
        aria-label={`Title of ${nameOfRow(row)}`}
        aria-invalid={error || undefined}
        autoComplete="off"
        enterKeyHint="done"
        value={title}
        onChange={(event) => {
          setTitle(event.target.value);
          actions.keepDraft(row, "titles", event.target.value);
          setError(false);
        }}
        onKeyDown={(event) => {
          // Not while a word is still being put together, as in Japanese.
          if (isInWord(event.nativeEvent)) return;
          if (event.key !== "Enter" && event.key !== "Escape") return;
          // Or Enter would go on to press the title, which then has the focus.
          event.preventDefault();
          end(event.key === "Enter", true);
        }}
        // Going elsewhere keeps what was typed.
        onBlur={() => {
          end(true, false);
        }}
      />
      {error && (
        <span role="alert" className="field-error">
          {messages.bad_title}
        </span>
      )}
    </span>
  );
}

function Note({ row, off, actions }: { row: Row; off: boolean; actions: RowActions }) {
  // The words are kept in one place, outside, as a change to another row can add to them.
  const text = actions.draft(row, "notes") ?? row.note;
  const [, drawAgain] = useReducer((times: number) => times + 1, 0);
  const field = useKeptTyping("notes");
  const typed = useRef(text);
  const place = useRef<[number, number]>([text.length, text.length]);
  useLayoutEffect(() => {
    if (typed.current === text) return;
    typed.current = text;
    // Words that come from elsewhere would take whoever is typing to the end of them.
    if (document.activeElement === field.current)
      field.current?.setSelectionRange(...place.current);
  }, [text, field]);
  useLayoutEffect(() => {
    if (actions.isAskedFor(row)) field.current?.focus();
  }, [actions, field, row]);
  const [busy, setBusy] = useState(false);
  const close = async (save: boolean) => {
    setBusy(true);
    await actions.closeNote(row, save ? text : null);
    setBusy(false);
  };
  const id = `note-${row.key}`;
  return (
    <tr role="row" className={`row-note depth-${row.depth}`}>
      <td role="cell" colSpan={4}>
        <label htmlFor={id}>
          Planning note for <b>{nameOfRow(row)}</b>
        </label>
        <textarea
          id={id}
          aria-describedby={`${id}-help`}
          rows={3}
          maxLength={5000}
          ref={field}
          dir="auto"
          value={text}
          onSelect={({ currentTarget: { selectionStart, selectionEnd } }) => {
            place.current = [selectionStart, selectionEnd];
          }}
          onChange={(event) => {
            const { value, selectionStart, selectionEnd } = event.target;
            typed.current = value;
            place.current = [selectionStart, selectionEnd];
            actions.keepDraft(row, "notes", value);
            drawAgain();
          }}
        />
        <p id={`${id}-help`} className="quiet">
          Only for planning. It is never printed.
        </p>
        <div className="actions">
          <Button busy={busy || off} onClick={() => void close(true)}>
            Save note
          </Button>
          <Button busy={busy || off} onClick={() => void close(false)}>
            Cancel
          </Button>
        </div>
      </td>
    </tr>
  );
}
