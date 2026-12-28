/**
 * For the tests: a small server that answers saves as the real one does, see
 * server/clcbook/writing/texts.py. web/e2e/saving.spec.ts puts the same questions to both.
 */

import { ApiError } from "../api";
import { same } from "./drafts";
import type { Doc, PieceText, Version } from "./types";

interface Row {
  id: number;
  text: Doc;
  revision: number;
  place: "body" | "trash";
  updatedBy: number;
  token: string | null;
  editor: number | null;
  device: string | null;
  seen: number;
}

const OPEN_FOR_MS = 120_000;
const no = (status: number, code: string) => new ApiError(status, code);

export class ModelServer {
  readonly rows = new Map<number, Row>();
  readonly versions: { piece: number; by: number; text: Doc; version: Version }[] = [];
  /** Whether a text is refused for what is in it. */
  isBad: (text: Doc) => boolean = () => false;
  private made = 0;

  constructor(private readonly now: () => number = () => Date.now()) {}

  add(id: number, text: Doc): void {
    this.rows.set(id, {
      ...{ id, text, revision: 1, place: "body", updatedBy: 1 },
      ...{ token: null, editor: null, device: null, seen: 0 },
    });
  }

  private find(id: number, inTrash = false): Row {
    const row = this.rows.get(id);
    if (row === undefined) throw no(404, "not_found");
    if (row.place === "trash" && !inTrash) throw no(409, "in_trash");
    return row;
  }

  private isOpen = (row: Row) => row.token !== null && this.now() - row.seen < OPEN_FOR_MS;

  read(user: number, id: number): PieceText {
    const row = this.find(id, true);
    const { device, editor, seen, text, revision, place } = row;
    const idle_seconds = Math.floor((this.now() - seen) / 1000);
    return {
      ...{ id, kind: "chapter", place, number: 1, title: `Piece ${id}`, status: "drafting" },
      ...{ note: "", words: 0, updated_at: "", text: structuredClone(text), revision },
      editing: this.isOpen(row)
        ? { device, name: `Person ${editor}`, mine: editor === user, idle_seconds }
        : null,
    };
  }

  open(user: number, id: number, device: string, take: boolean) {
    const row = this.find(id);
    if (this.isOpen(row) && !take) throw no(409, "open_elsewhere");
    const token = `${user}.${++this.made}`;
    Object.assign(row, { token, editor: user, device, seen: this.now() });
    return { token, piece: { ...this.read(user, id), editing: null } };
  }

  save(user: number, id: number, token: string, revision: number, text: Doc) {
    if (this.isBad(text)) throw no(422, "bad_text");
    const row = this.find(id);
    const isTheirs = row.token === null ? token.startsWith(`${user}.`) : row.token === token;
    if (!isTheirs || (row.token !== null && row.editor !== user)) throw no(409, "moved_elsewhere");
    const isSame = same(text, row.text);
    const again = isSame && row.updatedBy === user && revision === row.revision - 1;
    if (revision !== row.revision && !again) throw no(409, "changed_since");
    Object.assign(row, { token, editor: user, seen: this.now() });
    if (!isSame) {
      row.text = structuredClone(text);
      row.revision += 1;
      row.updatedBy = user;
    }
    return { revision: row.revision };
  }

  leave(user: number, id: number, token: string): void {
    const row = this.find(id, true);
    if (row.token === token && row.editor === user) row.token = null;
  }

  setAside(user: number, id: number, text: Doc): Version {
    if (this.isBad(text)) throw no(422, "bad_text");
    this.find(id, true);
    const there = this.versions.find(
      (one) => one.piece === id && one.by === user && same(one.text, text),
    );
    if (there !== undefined) return there.version;
    const version: Version = {
      ...{ id: ++this.made, created_at: "", by: `Person ${user}`, words: 0, reason: "unsent" },
      ...{ name: null, device: null, from_title: null },
    };
    this.versions.push({ piece: id, by: user, text: structuredClone(text), version });
    return version;
  }

  /** As a move in the outline does it: another text, and nobody has it open any more. */
  outlineChanges(user: number, id: number, change: (text: Doc) => Doc): void {
    const row = this.find(id, true);
    row.text = change(row.text);
    row.revision += 1;
    row.updatedBy = user;
    row.token = null;
    row.editor = null;
  }
}
