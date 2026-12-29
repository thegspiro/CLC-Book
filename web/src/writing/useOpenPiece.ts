import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { whenCalm } from "../calm";
import { codeOf, isEnded, useSession } from "../session";
import { canShow } from "./canShow";
import { NOT_WANTED, type Desk } from "./desks";
import { askToKeep } from "./drafts";
import type { SaveState } from "./saving";
import type { Doc, PieceText } from "./types";
import { useDesks } from "./useDesks";

export type Opened =
  | { is: "opening" }
  /** To write in. */
  | { is: "open"; desk: Desk; text: Doc }
  /** Only to read, because of what `code` says. */
  | { is: "elsewhere"; piece: PieceText; code: string }
  | { is: "problem"; code: string };

const saved: SaveState = {
  ...{ is: "saved", code: null, kept: true, locked: false, ended: false },
  version: null,
};

const gonePiece = new Set(["not_found", "not_allowed", "in_trash"]);

/** Opens a piece to write in, for as long as the screen shows it. */
export function useOpenPiece(id: number) {
  const { ended, hold } = useSession();
  const desks = useDesks();
  const [opened, setOpened] = useState<Opened>({ is: "opening" });
  const [saving, setSaving] = useState<SaveState>(saved);
  const [busy, setBusy] = useState(false);
  /** When the words were typed that an earlier window left, and that are in the text again. */
  const [back, setBack] = useState<number | null>(null);
  /** Who has it now, when it was taken over from here. */
  const [holder, setHolder] = useState<PieceText["editing"]>(null);
  const desk = useRef<Desk | null>(null);
  /** Of a text that is only read. */
  const readAt = useRef(0);
  const gone = useRef(false);

  /** Unless another visit to the page has it by now. */
  const letGo = (found: Desk) => {
    if (found.watcher !== null && found.watcher !== setSaving) return;
    found.watcher = null;
    void desks.close(found);
  };
  const show = (found: Desk) => {
    if (gone.current) {
      letGo(found);
      return;
    }
    if (!canShow(found.read())) {
      letGo(found);
      setOpened({ is: "problem", code: "cannot_show" });
      return;
    }
    desk.current = found;
    found.watcher = setSaving;
    setSaving(found.saver.state());
    setHolder(null);
    setOpened({ is: "open", desk: found, text: found.read() });
    void askToKeep();
  };

  const open = async (take: boolean) => {
    setBusy(true);
    try {
      const { desk: found, back } = await desks.open(id, take, {
        watch: setSaving,
        isGone: () => gone.current,
      });
      show(found);
      if (back !== null) setBack(back);
    } catch (cause) {
      const code = codeOf(cause);
      if (code === NOT_WANTED) return;
      if (code === "open_elsewhere" || code === "still_writing") await read(code);
      else fail(code);
    } finally {
      setBusy(false);
    }
  };
  const fail = (code: string) => {
    if (isEnded(code)) ended(code);
    else setOpened({ is: "problem", code });
  };
  const read = async (code: string) => {
    try {
      const piece = await api.get<PieceText>(`/pieces/${id}`);
      readAt.current = piece.revision;
      setOpened(
        canShow(piece.text)
          ? { is: "elsewhere", piece, code }
          : { is: "problem", code: "cannot_show" },
      );
    } catch (cause) {
      fail(codeOf(cause));
    }
  };

  /** What this window has and cannot save is among the earlier versions first, or nothing happens. */
  const openAgain = async (take: boolean): Promise<void> => {
    const old = desk.current;
    if (old !== null) {
      setBusy(true);
      old.watcher = null;
      await desks.close(old);
      setBusy(false);
      if (gone.current) return;
      if (desks.here(id) === old) {
        old.watcher = setSaving;
        setSaving(old.saver.state());
        return;
      }
      desk.current = null;
    }
    await open(take);
  };

  const latest = useRef({ open, openAgain, letGo });
  useEffect(() => {
    latest.current = { open, openAgain, letGo };
  });
  useEffect(() => {
    gone.current = false;
    // StrictMode takes the screen away and back at once. That must not open it twice.
    queueMicrotask(() => {
      if (!gone.current) void latest.current.open(false);
    });
    return () => {
      gone.current = true;
      const last = desk.current;
      desk.current = null;
      if (last !== null) latest.current.letGo(last);
    };
  }, [desks]);

  // The page stays when the session ends.
  const isOpen = opened.is === "open";
  useEffect(() => (isOpen ? hold() : undefined), [isOpen, hold]);

  // The text as it is now comes by itself when the words of this window are in a safe place.
  const isOver = saving.is === "changed" && saving.version !== null;
  useEffect(() => {
    if (isOver) return whenCalm(() => void latest.current.openAgain(false));
  }, [isOver]);

  // So does it when they were discarded, or are a loose piece now, unless there is none any more.
  const isFree = saving.is === "changed" && saving.ended && !gonePiece.has(saving.code ?? "");
  useEffect(() => {
    if (isFree) void latest.current.openAgain(false);
  }, [isFree]);

  const isTaken = saving.is === "moved" && saving.locked;
  useEffect(() => {
    if (!isTaken) return;
    let isCurrent = true;
    api.get<PieceText>(`/pieces/${id}`).then(
      ({ editing }) => {
        if (isCurrent) setHolder(editing);
      },
      () => undefined, // the page then says it without the name
    );
    return () => {
      isCurrent = false;
    };
  }, [isTaken, id]);

  return {
    ...{ opened, saving, busy, back, holder, openAgain },
    forgetBack: () => {
      setBack(null);
    },
    /** Of the text that is shown, also while it is only just coming to the screen. */
    revision: () => desk.current?.saver.revision() ?? readAt.current,
    flush: () => desk.current?.saver.flush() ?? Promise.resolve(true),
    keep: () => desk.current?.saver.keep() ?? Promise.resolve(true),
    retry: () => desk.current?.saver.retry(),
  };
}
