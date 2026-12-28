import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { codeOf, useSession } from "../session";
import { deviceName } from "./device";
import {
  closeDesk,
  openDesk,
  openHere,
  setAsideUnsaved,
  type Desk,
  type SaveState,
} from "./saving";
import { schema } from "./schema";
import type { Doc, PieceText } from "./types";

export type Opened =
  | { is: "opening" }
  /** To write in. */
  | { is: "open"; desk: Desk; text: Doc }
  /** Only to read, because of what `code` says. */
  | { is: "elsewhere"; piece: PieceText; code: string }
  | { is: "problem"; code: string };

/** Never shown with something missing: whoever then saved it would lose that. */
function canShow(text: Doc): boolean {
  try {
    schema.nodeFromJSON(text).check();
    return true;
  } catch {
    return false;
  }
}

/** Opens a piece to write in, for as long as the screen shows it. */
export function useOpenPiece(userKey: string, id: number) {
  const { signedOut } = useSession();
  const [opened, setOpened] = useState<Opened>({ is: "opening" });
  const [saving, setSaving] = useState<SaveState>({ is: "saved" });
  const [busy, setBusy] = useState(false);
  /** Whether words that could not be saved are now among the earlier versions. */
  const [kept, setKept] = useState(false);
  const desk = useRef<Desk | null>(null);
  const gone = useRef(false);

  const show = (found: Desk) => {
    if (gone.current) {
      void closeDesk(userKey, found);
      return;
    }
    if (!canShow(found.piece.text)) {
      void closeDesk(userKey, found);
      setOpened({ is: "problem", code: "cannot_show" });
      return;
    }
    desk.current = found;
    found.watcher = setSaving;
    setSaving(found.saver.state());
    setOpened({ is: "open", desk: found, text: found.read() });
  };

  const open = async (take: boolean) => {
    const here = openHere(userKey, id);
    if (here !== undefined) {
      show(here);
      void here.saver.flush();
      return;
    }
    setBusy(true);
    try {
      show(await openDesk(userKey, id, deviceName(), take));
    } catch (cause) {
      const code = codeOf(cause);
      if (code === "open_elsewhere" || code === "still_writing") await read(code);
      else fail(code);
    } finally {
      setBusy(false);
    }
  };
  const fail = (code: string) => {
    if (code === "not_signed_in") signedOut(true);
    else setOpened({ is: "problem", code });
  };
  const read = async (code: string) => {
    try {
      const piece = await api.get<PieceText>(`/pieces/${id}`);
      setOpened(
        canShow(piece.text)
          ? { is: "elsewhere", piece, code }
          : { is: "problem", code: "cannot_show" },
      );
    } catch (cause) {
      fail(codeOf(cause));
    }
  };

  /** What this window has and cannot save is kept first, or nothing happens. */
  const openAgain = async (take: boolean): Promise<void> => {
    const old = desk.current;
    if (old !== null) {
      setBusy(true);
      try {
        setKept(await setAsideUnsaved(userKey, old));
      } catch (cause) {
        const state: SaveState = { is: "failed", code: codeOf(cause), final: true };
        setSaving(state);
        return;
      } finally {
        setBusy(false);
      }
      old.watcher = null;
      desk.current = null;
    }
    await open(take);
  };

  const begin = useRef(open);
  useEffect(() => {
    gone.current = false;
    // StrictMode takes the screen away and back at once. That must not open it twice.
    queueMicrotask(() => {
      if (!gone.current) void begin.current(false);
    });
    return () => {
      gone.current = true;
      const last = desk.current;
      if (last === null) return;
      last.watcher = null;
      desk.current = null;
      void closeDesk(userKey, last);
    };
  }, [userKey]);

  return {
    opened,
    saving,
    busy,
    kept,
    openAgain,
    forgetKept: () => {
      setKept(false);
    },
    flush: () => desk.current?.saver.flush() ?? Promise.resolve(true),
  };
}
