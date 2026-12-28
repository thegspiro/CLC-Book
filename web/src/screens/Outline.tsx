import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useMe } from "../session";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
import { Layout } from "../ui/Layout";
import { Menu, type MenuItem } from "../ui/Menu";
import { Notice } from "../ui/Notice";
import { Title } from "../ui/Title";
import { useMedia } from "../useMedia";
import { AddForm, type Adding } from "../writing/AddForm";
import * as changes from "../writing/changes";
import { useFolded } from "../writing/folded";
import { MoveTo } from "../writing/MoveTo";
import { useOutline } from "../writing/outline";
import { PieceTable, type RowActions, type RowLook } from "../writing/PieceTable";
import { canMoveTo, may, places, possible, type MoveAs } from "../writing/places";
import {
  everyPiece,
  findPiece,
  firstNew,
  flat,
  holderName,
  isPart,
  landed,
  moveWords,
  numbered,
  rowsOf,
  titled,
  type Row,
} from "../writing/tree";
import type { Item, OutlineData, Target, Trashed } from "../writing/types";
import { useDragging } from "../writing/useDragging";
import { counted, daysLeft, nameOfRow } from "../writing/words";
import { Advice } from "./Advice";

/** What of a row has the focus. */
type RowPart = "title" | "menu" | "move" | "fold";

type Question =
  | { kind: "add"; adding: Adding; change: (title: string, holder?: number) => changes.Change }
  | { kind: "move"; row: Row; as: MoveAs }
  | { kind: "delete for good"; piece: Trashed };

const itemOf = (key: string): Item => {
  const [piece, heading] = key.split(".");
  return { piece_id: Number(piece), ...(heading === undefined ? {} : { heading_id: heading }) };
};
const noteOf = ({ item }: Row) => item.heading_id ?? `${item.piece_id}`;

/** The heading that the next section would be, where a new topic of this one goes. */
function endOfSection(outline: OutlineData, item: Item): { before?: string } {
  const piece = findPiece(outline, item.piece_id)?.entry;
  if (piece === undefined || isPart(piece)) return {};
  const headings = flat(piece);
  const at = headings.findIndex((heading) => heading.id === item.heading_id);
  const next = headings.find((heading, index) => index > at && heading.level === 1);
  return next === undefined ? {} : { before: next.id };
}

export function Outline() {
  const { outline, error, busy, change, reload, clearError, notes } = useOutline();
  const { role, user_key } = useMe();
  const [folded, setFolded] = useFolded(user_key);
  const [openNotes, setOpenNotes] = useState<ReadonlySet<string>>(() => new Set(notes.keys()));
  const [question, setQuestion] = useState<Question | null>(null);
  const [trashOpen, setTrashOpen] = useState(false);
  const [news, setNews] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const [now, setNow] = useState<string | null>(null);
  const [wanted, setWanted] = useState<{ key: string; part: RowPart } | null>(null);
  const reached = useRef(wanted);
  const canDrag = useMedia("(pointer: fine)");
  const arranges = may(role, "arrange the book");

  const main = useMemo(
    () => (outline === null ? [] : rowsOf(outline, ["front", "body", "back"], folded)),
    [outline, folded],
  );
  const loose = useMemo(
    () => (outline === null ? [] : rowsOf(outline, ["loose"], folded)),
    [outline, folded],
  );
  const aside = useMemo(
    () => (outline === null ? [] : rowsOf(outline, ["aside"], folded)),
    [outline, folded],
  );
  const rows = [...main, ...loose, ...aside];

  // --- the focus, which goes with what was changed

  useLayoutEffect(() => {
    if (wanted === null || reached.current === wanted) return;
    const row = document.querySelector(`[data-key="${wanted.key}"]`);
    const part =
      row?.querySelector<HTMLElement>(`[data-part="${wanted.part}"]`) ??
      row?.querySelector<HTMLElement>("button");
    if (!row || !part) return;
    reached.current = wanted;
    part.focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest" });
  });

  /** Opens the chapter it is in, if that is folded, and gives it the focus. */
  const goTo = (key: string, part: RowPart) => {
    const { piece_id, heading_id } = itemOf(key);
    if (heading_id !== undefined && folded.has(piece_id))
      setFolded(new Set([...folded].filter((id) => id !== piece_id)));
    setWanted({ key, part });
  };
  /** Whether nobody has gone on to something else since a change to this row was asked for. */
  const isHere = (row: Row | null) => {
    const active = document.activeElement;
    if (active === null || active === document.body) return true;
    return row !== null && active.closest(`[data-key="${row.key}"]`) !== null;
  };
  const toHeading = () => {
    document.querySelector("h1")?.focus();
  };

  const begin = () => {
    setSaid("");
    setNews(null);
  };

  /** Makes a change to a row, stays with it, and says what became of it. */
  const alter = async (
    row: Row,
    made: changes.Change,
    part: RowPart,
    words: (before: OutlineData, after: OutlineData, key: string | null) => string,
  ) => {
    if (outline === null) return false;
    begin();
    const shown = made.apply?.(outline) ?? outline;
    const soon = shown === outline ? row.key : landed(outline, shown, row.item);
    if (shown !== outline && soon !== null) goTo(soon, part);
    const outcome = await change(made);
    if (outcome === null) {
      if (isHere(row)) goTo(row.key, part);
      return false;
    }
    const { before, after } = outcome;
    const key = landed(before, after, row.item);
    setNow(key);
    if (key !== null && isHere(row)) goTo(key, part);
    setSaid(words(before, after, key));
    return true;
  };

  const move = (row: Row, to: Target, part: RowPart) =>
    void alter(row, changes.move(row.item, to, row.title), part, (before, after, key) =>
      key === null ? "Moved" : moveWords(before, after, row.item, itemOf(key)),
    );

  const remove = (row: Row) => {
    // The next row, or the one above if it was the last. A part leaves its chapters behind.
    const list = [main, loose, aside].find((some) => some.includes(row)) ?? main;
    const at = list.indexOf(row);
    const end = row.type === "part" ? at : list.findIndex((other) => other.key === row.last);
    const next = list[end + 1] ?? list[at - 1];
    begin();
    if (next === undefined) toHeading();
    else goTo(next.key, "title");
    void change(changes.trash(row.item, row.title)).then((outcome) => {
      if (outcome === null) goTo(row.key, "menu");
      else setSaid(`${nameOfRow(row)} is in the trash`);
    });
  };

  const reshape = (row: Row, shape: changes.Shape, words: (after: string) => string) => {
    const above = rows[rows.indexOf(row) - 1];
    void alter(row, changes.reshape(row.item, row.title, shape), "menu", (_, after, key) => {
      // A topic that was combined has become part of the text above.
      if (key === null && above !== undefined) goTo(above.key, "title");
      return `${nameOfRow(row)} ${words(key === null ? "" : holderName(after, itemOf(key)))}`;
    });
  };

  const splitAt = (row: Row) => {
    const heading = row.item.heading_id;
    if (heading === undefined) return;
    begin();
    void change(changes.split(row.item.piece_id, heading, row.title)).then((outcome) => {
      if (outcome === null) return;
      const key = firstNew(outcome.before, outcome.after);
      setNow(key);
      if (key !== null) goTo(key, "title");
      setSaid(`${nameOfRow(row)} now stands by itself`);
    });
  };

  const undo = (step: { id: number }) => {
    begin();
    void change(changes.undo(step)).then((outcome) => {
      if (outcome !== null) setSaid("Undone");
      if (isHere(null)) toHeading();
    });
  };

  const putBack = (piece: Trashed) => {
    begin();
    void change(changes.putBack(piece.id, piece.title)).then((outcome) => {
      if (outcome === null) return;
      const { before, after } = outcome;
      const key = firstNew(before, after) ?? `${piece.id}`;
      const name = titled(piece.title);
      setNow(key);
      goTo(key, "title");
      if (after.put_back_in === "loose")
        setNews(`“${name}” is now in Loose pieces, because the place it was in is gone.`);
      else setSaid(`Put ${name} back in ${holderName(after, itemOf(key))}`);
    });
  };

  const deleteForGood = (piece: Trashed) => {
    begin();
    setQuestion(null);
    void change(changes.deleteForGood(piece.id, piece.title)).then((outcome) => {
      if (outcome === null) return;
      setSaid(`${titled(piece.title)} is deleted for good`);
      const next = document.querySelector<HTMLElement>("#trash-list button, #trash-title button");
      if (isHere(null)) next?.focus();
    });
  };

  // --- adding

  const ask = (adding: Adding, made: (title: string, holder?: number) => changes.Change) => {
    clearError();
    setQuestion({ kind: "add", adding, change: made });
  };
  const later = "You can change it and move it at any time.";
  const addPiece = (what: string, piece: changes.NewPiece, hint = later) => {
    ask({ what, hint }, (title) => changes.addPiece(piece, title));
  };
  const addChapter = () => {
    // Where the book ends: in its last part, if that is what it ends with.
    const last = outline?.body.at(-1);
    const part = last !== undefined && isPart(last) ? { part_id: last.id } : {};
    addPiece("chapter", { kind: "chapter", place: "body", ...part });
  };
  const addSection = () => {
    if (outline === null) return;
    const all = everyPiece(outline);
    const holders = all.map(({ entry }) => ({ id: entry.id, name: numbered(entry) }));
    const last = all.findLast(({ shelf }) => shelf === "body") ?? all[0];
    // The chapter that was worked on last, or else the last one.
    const recent = holders.find((one) => one.id === (now === null ? 0 : itemOf(now).piece_id));
    const holder = recent?.id ?? last?.entry.id;
    if (holder === undefined) return;
    ask({ what: "section", hint: later, holders, holder }, (title, id = holder) =>
      changes.addSection({ piece_id: id, level: 1 }, title),
    );
  };
  const others = (): MenuItem[][] => {
    const sections = outline !== null && everyPiece(outline).length > 0;
    return [
      [
        ...(sections ? [{ label: "Section", onSelect: addSection }] : []),
        {
          label: "Part",
          onSelect: () => {
            addPiece("part", { kind: "part", place: "body" }, "A part holds chapters.");
          },
        },
        {
          label: "Loose piece",
          onSelect: () => {
            const hint = "It stays out of the book until you give it a place.";
            addPiece("loose piece", { kind: "page", place: "loose" }, hint);
          },
        },
      ],
      [
        {
          label: "Page before the chapters",
          onSelect: () => {
            const hint = "Such as a preface.";
            addPiece("page before the chapters", { kind: "page", place: "front" }, hint);
          },
        },
        {
          label: "Page after the chapters",
          onSelect: () => {
            const hint = "Such as an appendix.";
            addPiece("page after the chapters", { kind: "page", place: "back" }, hint);
          },
        },
      ],
    ];
  };
  const add = async (made: changes.Change) => {
    begin();
    const outcome = await change(made);
    if (outcome === null) return false;
    const key = firstNew(outcome.before, outcome.after);
    setQuestion(null);
    setNow(key);
    if (key !== null) goTo(key, "title");
    setSaid("Added");
    return true;
  };

  // --- the rows

  const menuOf = (row: Row, rename: () => void): MenuItem[][] => {
    if (outline === null) return [];
    const can = possible(outline, row, role);
    const { item } = row;
    const choice = (label: string, onSelect: () => void) => [{ label, onSelect }];
    const inside = () => {
      if (can.addInside === "chapter")
        addPiece("chapter", { kind: "chapter", place: "body", part_id: item.piece_id });
      if (can.addInside === "section")
        ask({ what: "section", hint: later }, (title) =>
          changes.addSection({ piece_id: item.piece_id, level: 1 }, title),
        );
      if (can.addInside === "topic")
        ask({ what: "topic", hint: later }, (title) =>
          changes.addSection(
            { piece_id: item.piece_id, level: 2, ...endOfSection(outline, item) },
            title,
          ),
        );
    };
    const { up, down } = can;
    return [
      [
        ...choice("Rename", rename),
        ...choice("Note", () => {
          actions.openNote(row);
        }),
        ...(can.addInside === null ? [] : choice(`Add ${can.addInside} in it`, inside)),
      ],
      [
        ...(up === null
          ? []
          : choice("Move up", () => {
              move(row, up, "menu");
            })),
        ...(down === null
          ? []
          : choice("Move down", () => {
              move(row, down, "menu");
            })),
      ],
      [
        ...(can.topic
          ? choice("Make it a topic", () => {
              reshape(row, { into: "topic" }, () => "is now a topic");
            })
          : []),
        ...(can.section
          ? choice("Make it a section", () => {
              reshape(row, { into: "section" }, () => "is now a section");
            })
          : []),
        ...(can.sectionSomewhere
          ? choice("Make it a section", () => {
              setQuestion({ kind: "move", row, as: "section" });
            })
          : []),
        ...(can.chapter
          ? choice("Make it a chapter", () => {
              reshape(row, { into: "chapter" }, () => "is now a chapter");
            })
          : []),
        ...(can.split
          ? choice("Split here", () => {
              splitAt(row);
            })
          : []),
        ...(can.combine
          ? choice("Combine with the one before", () => {
              reshape(row, { combine_with_previous: true }, (holder) =>
                holder === "" ? "is now part of the text before it" : `is now in ${holder}`,
              );
            })
          : []),
      ],
      [
        ...(can.aside
          ? choice("Set aside", () => {
              move(row, { place: "aside" }, "menu");
            })
          : []),
        ...(can.trash
          ? choice("Delete", () => {
              remove(row);
            })
          : []),
      ],
    ];
  };

  const actions: RowActions = {
    menu: menuOf,
    rename: (row, title) => {
      begin();
      setNow(row.key);
      void change(changes.rename(row.item, title));
    },
    setStatus: (row, status) => {
      begin();
      setNow(row.key);
      void change(changes.setStatus(row.item, row.title, status));
    },
    moveTo: (row) => {
      setQuestion({ kind: "move", row, as: "itself" });
    },
    fold: (row) => {
      const id = row.item.piece_id;
      const next = new Set(folded);
      if (!next.delete(id)) next.add(id);
      setFolded(next);
    },
    openNote: (row) => {
      setOpenNotes(new Set([...openNotes, noteOf(row)]));
    },
    closeNote: async (row, text) => {
      if (text !== null && text !== row.note) {
        begin();
        const outcome = await change(changes.setNote(row.item, row.title, text));
        if (outcome === null) return;
        setNow(row.key);
        setSaid("Note saved");
      }
      notes.delete(noteOf(row));
      setOpenNotes((open) => new Set([...open].filter((id) => id !== noteOf(row))));
      goTo(row.key, "menu");
    },
    draft: (row) => notes.get(noteOf(row)),
    keepDraft: (row, text) => {
      notes.set(noteOf(row), text);
    },
  };
  const latest = useRef(actions);
  useLayoutEffect(() => {
    latest.current = actions;
  });
  const [stable] = useState<RowActions>(() => ({
    menu: (...given) => latest.current.menu(...given),
    rename: (...given) => {
      latest.current.rename(...given);
    },
    setStatus: (...given) => {
      latest.current.setStatus(...given);
    },
    moveTo: (...given) => {
      latest.current.moveTo(...given);
    },
    fold: (...given) => {
      latest.current.fold(...given);
    },
    openNote: (...given) => {
      latest.current.openNote(...given);
    },
    closeNote: (...given) => latest.current.closeNote(...given),
    draft: (...given) => latest.current.draft(...given),
    keepDraft: (...given) => {
      latest.current.keepDraft(...given);
    },
  }));

  // The browser asks before the page is closed over a note that is not saved.
  useEffect(() => {
    const ask = (event: BeforeUnloadEvent) => {
      if (notes.size > 0) event.preventDefault();
    };
    window.addEventListener("beforeunload", ask);
    return () => {
      window.removeEventListener("beforeunload", ask);
    };
  }, [notes]);

  const { dragged, landing, handlers } = useDragging(outline, rows, (row, to) => {
    move(row, to, "title");
  });
  const line = landing !== null && "key" in landing ? landing : null;
  const shelfInto = landing !== null && "shelf" in landing ? landing.shelf : null;

  const look = (row: Row): RowLook => {
    const moveTo = outline !== null && canMoveTo(outline, row, role);
    return {
      edit: may(role, row.type === "part" ? "arrange the book" : "work in a chapter"),
      moveTo,
      handle: canDrag && moveTo,
      now: now === row.key,
      dragged: dragged === row.key,
      into: line?.into === row.key,
      line: line?.key === row.key ? `line-${line.edge} line-depth-${line.depth}` : null,
      noteOpen: openNotes.has(noteOf(row)),
    };
  };

  // --- the screen

  if (outline === null)
    return (
      <Layout menu account>
        <div className="outline">
          <div className="outline-head">
            <Title>Outline</Title>
          </div>
          {error === null ? (
            <p className="loading" role="status">
              Opening the outline
            </p>
          ) : (
            <>
              <Notice tone="error">
                <p>{error}</p>
              </Notice>
              <div className="actions">
                <Button onClick={() => void reload()}>Try again</Button>
              </div>
            </>
          )}
        </div>
      </Layout>
    );

  const bookIsEmpty = main.length === 0;
  const allIsEmpty = bookIsEmpty && loose.length + aside.length + outline.trash.length === 0;
  const { can_undo: step, totals } = outline;
  const foldable = [...main, ...loose, ...aside].filter((row) => row.sections > 0);
  const anyOpen = foldable.some((row) => !row.folded);
  const addOther = <Menu items={others}>Add something else</Menu>;
  const undoButton = step !== null && (
    <Button
      busy={busy}
      onClick={() => {
        undo(step);
      }}
    >
      {changes.undoNames[step.code]}
    </Button>
  );
  return (
    <Layout menu account>
      <div className="outline" {...handlers}>
        <div className="outline-head">
          <Title>Outline</Title>
          <div className="actions">
            {undoButton}
            {arranges && !bookIsEmpty && (
              <>
                {addOther}
                <Button kind="main" onClick={addChapter}>
                  Add chapter
                </Button>
              </>
            )}
          </div>
        </div>
        {!bookIsEmpty && <Advice />}
        <p id="rename-hint" hidden>
          Choose it to change the title
        </p>
        {bookIsEmpty ? (
          <div className="first-chapter">
            <p className="lead">
              {arranges
                ? allIsEmpty
                  ? "Your book begins here: give your first chapter a title, and change it whenever you like."
                  : "There are no chapters now. Add one, or put one back from below."
                : "There are no chapters yet."}
            </p>
            {arranges && (
              <div className="actions">
                <Button kind="main" onClick={addChapter}>
                  Add chapter
                </Button>
                {addOther}
              </div>
            )}
          </div>
        ) : (
          <>
            <PieceTable
              name="The book"
              headings
              rows={main}
              look={look}
              actions={stable}
              tools={
                foldable.length > 1 && (
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => {
                      setFolded(new Set(anyOpen ? foldable.map((row) => row.item.piece_id) : []));
                    }}
                  >
                    {anyOpen ? "Fold all" : "Open all"}
                  </button>
                )
              }
            />
            <p className="quiet totals">
              {counted(totals.chapters, "chapter")}, {counted(totals.words, "word")}
              {totals.come_back > 0 &&
                `, ${counted(totals.come_back, "place", "places")} to come back to`}
            </p>
          </>
        )}
        {!allIsEmpty && (
          <>
            <Below
              name="Loose pieces"
              shelf="loose"
              into={shelfInto === "loose"}
              count={counted(outline.loose.length, "piece")}
              about="Writing that you do not know yet where to put. It stays out of the book until you do."
            >
              {loose.length > 0 && (
                <PieceTable name="Loose pieces" rows={loose} look={look} actions={stable} />
              )}
            </Below>
            <Below
              name="Set aside"
              shelf="aside"
              into={shelfInto === "aside"}
              count={counted(outline.aside.length, "piece")}
              about="Taken out of the book, but kept here. It is never printed."
            >
              {aside.length > 0 && (
                <PieceTable name="Set aside" rows={aside} look={look} actions={stable} />
              )}
            </Below>
            <Below
              name="Trash"
              shelf="trash"
              into={false}
              count={counted(outline.trash.length, "piece")}
              about="Deleted pieces stay here for 30 days, and you can put them back."
              open={trashOpen}
              onOpen={() => {
                setTrashOpen(!trashOpen);
              }}
            >
              {trashOpen && outline.trash.length > 0 && (
                <TrashList
                  pieces={outline.trash}
                  mayChange={arranges}
                  putBack={putBack}
                  askToDelete={(piece) => {
                    setQuestion({ kind: "delete for good", piece });
                  }}
                />
              )}
            </Below>
          </>
        )}
        {bookIsEmpty && <Advice />}
      </div>
      <p className="sr-only" aria-live="polite">
        {said}
      </p>
      <Float error={question?.kind === "add" ? null : error} news={news}>
        <Button
          onClick={() => {
            clearError();
            setNews(null);
          }}
        >
          Close
        </Button>
      </Float>
      {question?.kind === "add" && (
        <AddForm
          adding={question.adding}
          error={error}
          onAdd={(title, holder) => add(question.change(title, holder))}
          onClose={() => {
            clearError();
            setQuestion(null);
          }}
        />
      )}
      {question?.kind === "move" && (
        <MoveTo
          title={`${question.as === "section" ? "Make a section of" : "Move"} “${nameOfRow(question.row)}”`}
          places={places(outline, question.row, question.as, arranges)}
          onClose={(to) => {
            setQuestion(null);
            if (to !== null) move(question.row, to, question.as === "section" ? "menu" : "move");
          }}
        />
      )}
      {question?.kind === "delete for good" && (
        <AskToDelete
          piece={question.piece}
          onClose={(sure) => {
            if (sure) deleteForGood(question.piece);
            else setQuestion(null);
          }}
        />
      )}
    </Layout>
  );
}

/** A list below the outline. With `onOpen`, it is folded until it is asked for. */
function Below(props: {
  name: string;
  shelf: string;
  into: boolean;
  count: string;
  about: string;
  open?: boolean;
  onOpen?: () => void;
  children: ReactNode;
}) {
  const { name, shelf, into, count, about, open, onOpen, children } = props;
  const id = `${shelf}-title`;
  return (
    <section
      aria-labelledby={id}
      className={`below below-${shelf}${into ? " below-into" : ""}`}
      data-shelf={shelf}
    >
      <div className="below-head">
        <h2 id={id}>
          {onOpen === undefined ? (
            name
          ) : (
            <button type="button" className="below-open" aria-expanded={open} onClick={onOpen}>
              {name}
              <Icon name={open ? "down" : "right"} />
            </button>
          )}
        </h2>
        <span>{count}</span>
        <span className="quiet">{about}</span>
      </div>
      {children}
    </section>
  );
}

function TrashList(props: {
  pieces: Trashed[];
  mayChange: boolean;
  putBack: (piece: Trashed) => void;
  askToDelete: (piece: Trashed) => void;
}) {
  const { pieces, mayChange, putBack, askToDelete } = props;
  return (
    <ul id="trash-list" className="trash-list">
      {pieces.map((piece) => {
        const name = titled(piece.title);
        const from = piece.came_from.title;
        return (
          <li key={piece.id}>
            <div>
              <b>{name}</b>
              <span className="quiet">
                {piece.kind === "part" ? "Part" : counted(piece.words, "word")}
                {from !== null && `, from ${titled(from)}`}
              </span>
            </div>
            <span>{daysLeft(piece.removed_at)}</span>
            {mayChange && (
              <span className="trash-actions">
                <button
                  type="button"
                  className="link-button"
                  onClick={() => {
                    putBack(piece);
                  }}
                >
                  Put back <span className="sr-only">{name}</span>
                </button>
                <button
                  type="button"
                  className="link-button"
                  onClick={() => {
                    askToDelete(piece);
                  }}
                >
                  Delete for good <span className="sr-only">{name}</span>
                </button>
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function AskToDelete(props: { piece: Trashed; onClose: (sure: boolean) => void }) {
  const { piece, onClose } = props;
  return (
    <Dialog
      title={`Delete “${titled(piece.title)}” for good?`}
      onClose={() => {
        onClose(false);
      }}
    >
      <p>
        {piece.words > 0
          ? `Its ${counted(piece.words, "word")} will be gone, with `
          : "It goes with "}
        all its earlier versions. This cannot be undone.
      </p>
      <div className="actions">
        <Button
          onClick={() => {
            onClose(false);
          }}
        >
          Keep it
        </Button>
        <Button
          kind="main"
          onClick={() => {
            onClose(true);
          }}
        >
          Delete for good
        </Button>
      </div>
    </Dialog>
  );
}

/** Over the bottom of the window, so that it is seen wherever the page is and moves nothing. */
function Float(props: { error: string | null; news: string | null; children: ReactNode }) {
  const { error, news, children } = props;
  const id = useId();
  if (error === null && news === null) return null;
  return (
    <div className="float" key={error ?? id}>
      <Notice tone={error === null ? "info" : "error"}>
        <p role={error === null ? "status" : undefined}>{error ?? news}</p>
        {children}
      </Notice>
    </div>
  );
}
