import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { useMe } from "../session";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Float } from "../ui/Float";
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
  flat,
  holderName,
  isPart,
  itemOf,
  landed,
  madeBy,
  moveWords,
  numbered,
  rowsOf,
  shelves,
  titled,
  type Outcome,
  type Row,
} from "../writing/tree";
import type { Item, OutlineData, Target, Trashed } from "../writing/types";
import { useOffered, WaitingWords } from "../writing/UnsentWords";
import { useDragging } from "../writing/useDragging";
import { versionsPath } from "../writing/versions";
import { counted, daysLeft, nameOfRow } from "../writing/words";
import { Advice } from "./Advice";

/** What of a row has the focus. */
type RowPart = "title" | "menu" | "move" | "row";

/** What had the focus when something was asked for, or was given it because of that. */
interface Held {
  element: Element | null;
}

interface Wanted {
  /** Where to look, from the first choice to the last. */
  places: { key: string; part: RowPart }[];
  /** Whether to go to the top if none of them is there. */
  orTop: boolean;
  held: Held;
  /** Because of an answer, so only if the person has not gone on in the meantime. */
  late: boolean;
}

type Question =
  | {
      kind: "add";
      id: number;
      adding: Adding;
      change: (title: string, holder?: number) => changes.Change;
      failed?: boolean;
    }
  | { kind: "move"; row: Row; as: MoveAs }
  | { kind: "delete for good"; piece: Trashed };

const noteOf = (item: Item) => item.heading_id ?? `${item.piece_id}`;

const holding = (): Held => ({ element: document.activeElement });

/**
 * Whether the focus is where it was, or nowhere, because what had it has left the page. In a
 * field someone may be typing, so nothing takes it away from there.
 */
function isStillThere({ element }: Held): boolean {
  const active = document.activeElement;
  if (active === null || active === document.body)
    return element === null || element === document.body || !element.isConnected;
  return active === element && !active.matches("input, textarea, select");
}

/** What of the row can have the focus, or null if the row is not there. */
function find({ key, part }: Wanted["places"][number]): HTMLElement | null {
  const row = document.querySelector<HTMLElement>(`[data-key="${key}"], [data-trash="${key}"]`);
  if (row === null || part === "row") return row;
  return row.querySelector<HTMLElement>(`[data-part="${part}"]`) ?? row.querySelector("button");
}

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
  const shared = useOutline();
  const offered = useOffered();
  const navigate = useNavigate();
  const { outline, error, uncertain, busy, waiting, change, reload, clearError, drafts } = shared;
  const { notes } = drafts;
  const { role, user_key } = useMe();
  const [folded, setFolded] = useFolded(user_key);
  const [openNotes, setOpenNotes] = useState<ReadonlySet<string>>(
    () => new Set([...notes.keys()].filter((id) => !drafts.sending.has(id))),
  );
  const [question, setQuestion] = useState<Question | null>(null);
  const [trashOpen, setTrashOpen] = useState(false);
  const [news, setNews] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const [now, setNow] = useState<string | null>(null);
  const [wanted, setWanted] = useState<Wanted | null>(null);
  const reached = useRef(wanted);
  const questions = useRef(0);
  const openQuestion = useRef(question);
  const noteAskedFor = useRef<string | null>(null);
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
    openQuestion.current = question;
  });

  useLayoutEffect(() => {
    if (wanted === null || reached.current === wanted) return;
    const { places: choices, orTop, held, late } = wanted;
    if (late && !isStillThere(held)) {
      reached.current = wanted;
      return;
    }
    const found = choices.map(find).find((one) => one !== null);
    const part = found ?? (orTop ? document.querySelector("h1") : null);
    if (part === null) return;
    reached.current = wanted;
    held.element = part;
    if (document.activeElement === part) return;
    part.focus({ preventScroll: true });
    (part.closest("[data-key]") ?? part).scrollIntoView({ block: "nearest" });
  });

  /** Opens the chapter it is in, if that is folded, and gives it the focus. */
  const goTo = (key: string, part: RowPart, held: Held = holding()) => {
    unfold(key);
    setWanted({ places: [{ key, part }], orTop: false, held, late: false });
  };
  const unfold = (key: string) => {
    const { piece_id, heading_id } = itemOf(key);
    if (heading_id !== undefined && folded.has(piece_id))
      setFolded(new Set([...folded].filter((id) => id !== piece_id)));
  };
  /**
   * The same because of an answer. All that runs after an `await` moves the focus by this alone,
   * or the keys that someone is pressing by then would become commands.
   */
  const goLater = (held: Held, choices: Wanted["places"], orTop = true) => {
    const [first] = choices;
    if (first !== undefined && isStillThere(held)) unfold(first.key);
    // Looked at again once the answer is on the screen: what had the focus may go with it.
    setWanted({ places: choices, orTop, held, late: true });
  };
  /** This row, or those around it if it is gone: the ones below first. */
  const orNeighbor = (row: Row, part: RowPart): Wanted["places"] => {
    const at = rows.indexOf(row);
    const around = [...rows.slice(at + 1), ...rows.slice(0, Math.max(at, 0)).toReversed()];
    return [{ key: row.key, part }, ...around.map(({ key }) => ({ key, part: "title" as const }))];
  };

  const begin = (words = "") => {
    setSaid(words);
    setNews(null);
  };

  /** What is not saved goes along when its section or piece gets another id. */
  const follow = (outcome: Outcome, old: string | null, key: string | null) => {
    if (old !== null && key !== null) drafts.join(old, noteOf(itemOf(key)));
    const { after } = outcome;
    const present = new Set([
      ...rowsOf(after, shelves).map((row) => noteOf(row.item)),
      ...after.trash.map((piece) => `${piece.id}`),
    ]);
    drafts.rehome(present);
    setOpenNotes((open) => new Set([...open].map((id) => drafts.home(id, present))));
  };

  /** The server joins the saved notes of these two. This does the same with what is not saved. */
  const joinNotes = (before: OutlineData, row: Row, into: Row) => {
    const [gone, stays] = [noteOf(row.item), noteOf(into.item)];
    if (!notes.has(gone) && !notes.has(stays)) return;
    // As they were just before, since one may have been saved after this was asked for.
    const were = rowsOf(before, shelves);
    const both = [into, row].map(
      (one) => notes.get(noteOf(one.item)) ?? (were.find(({ key }) => key === one.key) ?? one).note,
    );
    notes.set(stays, both.filter(Boolean).join("\n"));
    notes.delete(gone);
    setOpenNotes((open) => new Set([...open, stays].filter((id) => id !== gone)));
  };

  /** Makes a change to a row, stays with it, and says what became of it. */
  const alter = async (
    row: Row,
    made: changes.Change,
    part: RowPart,
    words: (before: OutlineData, after: OutlineData, key: string | null) => string,
    // The row that has its writing now, if it is no row any more.
    into: Row | null = null,
  ) => {
    if (outline === null) return;
    begin(made.waits && `${made.waits.words} ${nameOfRow(row)}`);
    const held = holding();
    const shown = made.apply?.(outline) ?? outline;
    const soon = shown === outline ? null : landed({ before: outline, after: shown }, row.item);
    if (soon !== null) goTo(soon, part, held);
    const outcome = await change(made, (outcome) => {
      const key = landed(outcome, row.item);
      if (key === null && into !== null) joinNotes(outcome.before, row, into);
      follow(outcome, noteOf(row.item), key);
    });
    if (outcome === null) {
      setSaid("");
      goLater(held, orNeighbor(row, part));
      return;
    }
    const { before, after } = outcome;
    const key = landed(outcome, row.item);
    setNow(key);
    goLater(held, key !== null ? [{ key, part }] : into === null ? [] : [{ key: into.key, part }]);
    setSaid(words(before, after, key));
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
    const held = holding();
    if (next === undefined) setWanted({ places: [], orTop: true, held, late: false });
    else goTo(next.key, "title", held);
    void change(changes.trash(row.item, row.title), (outcome) => {
      const was = new Set(outcome.before.trash.map(({ id }) => id));
      const fresh = outcome.after.trash.filter(({ id }) => !was.has(id));
      // Without the answer, only if nobody else has put something there meanwhile.
      const guess = fresh.length === 1 ? `${fresh[0]?.id}` : null;
      const { piece_id, heading_id } = row.item;
      const key = heading_id === undefined ? `${piece_id}` : (outcome.made ?? guess);
      follow(outcome, noteOf(row.item), key);
    }).then((outcome) => {
      if (outcome === null) goLater(held, orNeighbor(row, "menu"));
      else setSaid(`${nameOfRow(row)} is in the trash`);
    });
  };

  const reshape = (row: Row, shape: changes.Shape, words: (after: string) => string) => {
    // A topic that is combined becomes part of the text above it.
    const above = "into" in shape || row.type !== "topic" ? null : rows[rows.indexOf(row) - 1];
    void alter(
      row,
      changes.reshape(row.item, row.title, shape),
      "menu",
      (_, after, key) =>
        `${nameOfRow(row)} ${words(key === null ? "" : holderName(after, itemOf(key)))}`,
      above,
    );
  };

  const splitAt = (row: Row) => {
    const heading = row.item.heading_id;
    if (heading === undefined) return;
    const made = changes.split(row.item.piece_id, heading, row.title);
    void alter(row, made, "title", () => `${nameOfRow(row)} now stands by itself`);
  };

  const undo = (step: changes.Step) => {
    begin("Undoing");
    const held = holding();
    void change(changes.undo(step), (outcome) => {
      follow(outcome, null, null);
    }).then((outcome) => {
      const left = outcome === null ? null : changes.leftBehind(outcome.after);
      setNews(left);
      setSaid(outcome === null || left !== null ? "" : "Undone");
      goLater(held, []);
    });
  };

  const putBack = (piece: Trashed) => {
    begin(`Putting back ${titled(piece.title)}`);
    const held = holding();
    const rowNow = (outcome: Outcome) => landed(outcome, { piece_id: piece.id }) ?? `${piece.id}`;
    void change(changes.putBack(piece.id, piece.title), (outcome) => {
      follow(outcome, `${piece.id}`, rowNow(outcome));
    }).then((outcome) => {
      if (outcome === null) {
        setSaid("");
        goLater(held, inTrash(piece));
        return;
      }
      const { after } = outcome;
      const key = rowNow(outcome);
      const name = titled(piece.title);
      setNow(key);
      goLater(held, [{ key, part: "title" }]);
      if (after.put_back_in === "loose") {
        setSaid("");
        setNews(`“${name}” is now in Loose pieces, because the place it was in is gone.`);
      } else setSaid(`Put ${name} back in ${holderName(after, itemOf(key))}`);
    });
  };

  /** This piece in the trash, the one after it, the one before it, or the name of the list. */
  const inTrash = (piece: Trashed): Wanted["places"] => {
    const all = outline?.trash ?? [];
    const at = all.findIndex((one) => one.id === piece.id);
    return [
      ...[piece, all[at + 1], all[at - 1]].flatMap((one) =>
        one === undefined ? [] : [{ key: changes.trashKey(one.id), part: "title" as const }],
      ),
      { key: "trash", part: "title" },
    ];
  };

  const deleteForGood = (piece: Trashed) => {
    begin(`Deleting ${titled(piece.title)}`);
    setQuestion(null);
    // The dialog gives the focus back to the button that opened it, which is in the trash.
    const held: Held = { element: null };
    setWanted({ places: inTrash(piece), orTop: false, held, late: false });
    void change(changes.deleteForGood(piece.id, piece.title), () => {
      const headings = piece.sections.flatMap((one) => [one, ...one.topics]);
      for (const id of [`${piece.id}`, ...headings.map((one) => one.id)]) {
        notes.delete(id);
        drafts.titles.delete(id);
      }
    }).then((outcome) => {
      setSaid(outcome === null ? "" : `${titled(piece.title)} is deleted for good`);
      goLater(held, inTrash(piece));
    });
  };

  const lookAgain = async () => {
    const held = holding();
    // The button goes once it is known, so on to what this was about.
    if (await reload()) goLater(held, now === null ? [] : [{ key: now, part: "title" }]);
  };

  // --- adding

  const ask = (adding: Adding, made: (title: string, holder?: number) => changes.Change) => {
    questions.current += 1;
    setQuestion({ kind: "add", id: questions.current, adding, change: made });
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
  const add = async (id: number, made: changes.Change, typedOn: () => boolean) => {
    begin("Adding");
    const outcome = await change(made, (outcome) => {
      follow(outcome, null, null);
    });
    // It may have been closed since, and another one opened.
    const open = openQuestion.current;
    const isOpen = open?.kind === "add" && open.id === id;
    if (outcome === null) {
      setSaid("");
      if (isOpen) setQuestion({ ...open, failed: true });
      return false;
    }
    const key = madeBy(outcome);
    if (isOpen) {
      setQuestion(null);
      // Someone who goes on typing gets the row, where no key does anything.
      if (key !== null) goTo(key, typedOn() ? "row" : "title");
    }
    setNow(key);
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
        ...(row.type === "piece"
          ? choice("Earlier versions", () => void navigate(versionsPath(item.piece_id)))
          : []),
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
      const held = holding();
      // Ended with a key, so it goes from the field back to the title.
      if (held.element instanceof HTMLInputElement) goTo(row.key, "title", held);
      void change(changes.rename(row.item, title)).then((outcome) => {
        if (outcome === null) goLater(held, orNeighbor(row, "title"));
      });
    },
    setStatus: (row, status) => {
      begin();
      setNow(row.key);
      const held = holding();
      void change(changes.setStatus(row.item, row.title, status)).then((outcome) => {
        if (outcome === null) goLater(held, orNeighbor(row, "title"));
      });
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
      noteAskedFor.current = noteOf(row.item);
      setOpenNotes(new Set([...openNotes, noteOf(row.item)]));
    },
    closeNote: async (row, text) => {
      const id = noteOf(row.item);
      const held = holding();
      const close = () => {
        notes.delete(id);
        setOpenNotes((open) => new Set([...open].filter((one) => one !== id)));
      };
      if (text === null || text === row.note) {
        close();
        goTo(row.key, "menu");
        return;
      }
      begin("Saving the note");
      const outcome = await change(changes.setNote(row.item, row.title, text));
      if (outcome === null) {
        setSaid("");
        goLater(held, orNeighbor(row, "menu"));
        return;
      }
      setNow(row.key);
      setSaid("Note saved");
      // Whoever has gone back to it, or has written more, is not finished with it.
      const isTyping = document.activeElement?.id === `note-${row.key}`;
      if (isTyping || (notes.get(id) ?? text) !== text) return;
      close();
      goLater(held, orNeighbor(row, "menu"));
    },
    draft: (row, of) => drafts[of].get(noteOf(row.item)),
    keepDraft: (row, of, text) => {
      if (text === null) drafts[of].delete(noteOf(row.item));
      else drafts[of].set(noteOf(row.item), text);
    },
    isAskedFor: (row) => {
      if (noteAskedFor.current !== noteOf(row.item)) return false;
      noteAskedFor.current = null;
      return true;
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
    isAskedFor: (...given) => latest.current.isAskedFor(...given),
  }));

  const { dragged, landing, handlers } = useDragging(outline, rows, (row, to) => {
    move(row, to, "title");
  });
  const line = landing !== null && "key" in landing ? landing : null;
  const shelfInto = landing !== null && "shelf" in landing ? landing.shelf : null;

  // What waits, with all that belongs to it.
  const waitingRows = new Map<string, string>();
  for (const [key, words] of waiting) {
    const at = rows.findIndex((row) => row.key === key);
    const end = rows.findIndex((row) => row.key === rows[at]?.last);
    for (const row of at === -1 ? [] : rows.slice(at, end + 1))
      waitingRows.set(row.key, row.key === key ? words : (waitingRows.get(row.key) ?? ""));
  }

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
      noteOpen: openNotes.has(noteOf(row.item)),
      waiting: waitingRows.get(row.key) ?? null,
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
  const addOther = (
    <Menu items={others}>
      Add&nbsp;<span className="wide-only">something else</span>
      <span className="phone-only">other</span>
    </Menu>
  );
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
        <WaitingWords />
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
        {!allIsEmpty && (
          <Link className="link link-tall find-link" to="/find">
            <Icon name="find" />
            Find in the book
          </Link>
        )}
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
            {arranges && allIsEmpty && (
              <p>
                Is it already written in Word?{" "}
                <Link className="link link-tall" to="/import">
                  Bring in a Word file
                </Link>
              </p>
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
                  waiting={waiting}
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
      {error === null && news === null && offered.float}
      <Float error={question?.kind === "add" && question.failed ? null : error} news={news}>
        {uncertain && <Button onClick={() => void lookAgain()}>Look again</Button>}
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
          key={question.id}
          adding={question.adding}
          error={error}
          onAdd={(title, holder, typedOn) =>
            add(question.id, question.change(title, holder), typedOn)
          }
          onClose={() => {
            if (question.failed && !uncertain) clearError();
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
        <h2 id={id} data-trash={onOpen && shelf}>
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
  waiting: ReadonlyMap<string, string>;
  mayChange: boolean;
  putBack: (piece: Trashed) => void;
  askToDelete: (piece: Trashed) => void;
}) {
  const { pieces, waiting, mayChange, putBack, askToDelete } = props;
  return (
    <ul id="trash-list" className="trash-list">
      {pieces.map((piece) => {
        const name = titled(piece.title);
        const from = piece.came_from.title;
        const key = changes.trashKey(piece.id);
        const words = waiting.get(key);
        const off = words !== undefined || undefined;
        return (
          <li key={piece.id} data-trash={key}>
            <div>
              <b dir="auto">{name}</b>
              <span className="quiet">
                {piece.kind === "part" ? "Part" : counted(piece.words, "word")}
                {from !== null && `, from ${titled(from)}`}
              </span>
            </div>
            <span>{off ? `${words}…` : daysLeft(piece.removed_at)}</span>
            {mayChange && (
              <span className="trash-actions">
                <button
                  type="button"
                  className="link-button"
                  aria-disabled={off}
                  onClick={() => {
                    if (!off) putBack(piece);
                  }}
                >
                  Put back <span className="sr-only">{name}</span>
                </button>
                <button
                  type="button"
                  className="link-button"
                  aria-disabled={off}
                  onClick={() => {
                    if (!off) askToDelete(piece);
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
  const { words, photos } = piece;
  const its = [
    words > 0 && counted(words, "word"),
    photos > 0 && (photos === 1 && words === 0 ? "photo" : counted(photos, "photo")),
  ]
    .filter(Boolean)
    .join(" and ");
  return (
    <Dialog
      title={`Delete “${titled(piece.title)}” for good?`}
      onClose={() => {
        onClose(false);
      }}
    >
      <p>
        {words > 0
          ? `Its ${its} will be gone, with `
          : `It goes with ${its === "" ? "" : `its ${its} and `}`}
        all its earlier versions. This cannot be undone.
        {photos > 0 &&
          ` The ${photos === 1 ? "photo itself stays" : "photos themselves stay"} in your photos.`}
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
