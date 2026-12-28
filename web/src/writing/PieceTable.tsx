import { memo, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { messages } from "../messages";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Menu, type MenuItem } from "../ui/Menu";
import { isTooLong, tidy } from "./title";
import type { Row } from "./tree";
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
  /** What was typed in the note and not saved yet. */
  draft: (row: Row) => string | undefined;
  keepDraft: (row: Row, text: string) => void;
}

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
  const { row, actions, edit, moveTo, handle, now, dragged, into, line, noteOpen } = props;
  const [renaming, setRenaming] = useState(false);
  const refocus = useRef(false);
  const titleButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (renaming || !refocus.current) return;
    refocus.current = false;
    titleButton.current?.focus();
  }, [renaming]);
  const name = nameOfRow(row);
  const looks = [
    ...["row", `row-${row.type}`, `depth-${row.depth}`],
    now && "row-now",
    dragged && "row-dragged",
    into && "row-into",
    line,
  ];
  // The number is said before it, with the kind.
  const title = (
    <>
      {row.number !== null && <span aria-hidden="true">{row.number}. </span>}
      <span className="row-title">{name}</span>
    </>
  );
  const startRename = () => {
    setRenaming(true);
  };
  return (
    <>
      <tr role="row" data-key={row.key} className={looks.filter(Boolean).join(" ")}>
        <th role="rowheader" scope="row" className="cell-piece">
          {handle && (
            <span className="handle" draggable="true" title="Drag to move" aria-hidden="true">
              <Icon name="handle" />
            </span>
          )}
          {renaming ? (
            <Rename
              row={row}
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
              {edit ? (
                <button
                  ref={titleButton}
                  type="button"
                  className="title-button"
                  data-part="title"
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
            </span>
          )}
        </th>
        <td role="cell" className="cell-status">
          {(row.type === "piece" || row.type === "section") &&
            (edit ? (
              <StatusChoice row={row} name={name} set={actions.setStatus} />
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
              onClick={() => {
                actions.moveTo(row);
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
              items={() => actions.menu(row, startRename)}
            >
              <Icon name="more" />
            </Menu>
          )}
        </td>
      </tr>
      {noteOpen && <Note row={row} actions={actions} />}
    </>
  );
}, same);

function StatusChoice(props: { row: Row; name: string; set: (row: Row, status: Status) => void }) {
  const { row, name, set } = props;
  return (
    <span className="status">
      <select
        className={`status-${row.status}`}
        aria-label={`Status of ${name}`}
        value={row.status}
        onChange={(event) => {
          set(row, event.target.value as Status);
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
function Rename(props: { row: Row; done: (title: string | null, byKey: boolean) => void }) {
  const { row, done } = props;
  const [title, setTitle] = useState(row.title);
  const [error, setError] = useState(false);
  const ended = useRef(false);
  const end = (save: boolean, byKey: boolean) => {
    if (ended.current) return;
    const words = tidy(title);
    if (save && isTooLong(words)) {
      setError(true);
      return;
    }
    ended.current = true;
    done(save && words !== "" && words !== row.title ? words : null, byKey);
  };
  return (
    <span className="rename">
      <input
        ref={(input) => {
          // Only when it appears, with all of it selected, so that typing replaces it.
          if (input !== null && input.dataset.seen === undefined) {
            input.dataset.seen = "";
            input.focus();
            input.select();
          }
        }}
        aria-label={`Title of ${nameOfRow(row)}`}
        aria-invalid={error || undefined}
        autoComplete="off"
        enterKeyHint="done"
        value={title}
        onChange={(event) => {
          setTitle(event.target.value);
          setError(false);
        }}
        onKeyDown={(event) => {
          // Not while a word is still being put together, as in Japanese.
          if (event.nativeEvent.isComposing) return;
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

function Note({ row, actions }: { row: Row; actions: RowActions }) {
  const [text, setText] = useState(() => actions.draft(row) ?? row.note);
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
          ref={(area) => {
            // Only when it appears because someone asked for it.
            if (area !== null && area.dataset.seen === undefined) {
              area.dataset.seen = "";
              if (actions.draft(row) === undefined) area.focus();
            }
          }}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            actions.keepDraft(row, event.target.value);
          }}
        />
        <p id={`${id}-help`} className="quiet">
          Only for planning. It is never printed.
        </p>
        <div className="actions">
          <Button busy={busy} onClick={() => void close(true)}>
            Save note
          </Button>
          <Button busy={busy} onClick={() => void close(false)}>
            Cancel
          </Button>
        </div>
      </td>
    </tr>
  );
}
