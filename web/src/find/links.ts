import type { Passage } from "../writing/found";
import type { Match } from "./types";

/** Where a place in a text is, for a link. */
export interface ToText {
  to: string;
  state?: { passage: Passage };
}

type Place = Pick<Match, "where" | "note_id" | "heading_id" | "block" | "start" | "end" | "words">;

/** With the section too, for a new window, which does not get the rest. */
export function linkToText(piece: number, match: Place): ToText {
  const to = `/write/${piece}`;
  if (match.where === "footnote") return { to: `${to}#${match.note_id ?? ""}` };
  const { block, start, end, words, heading_id } = match;
  const passage = { ...{ block, start, end, words } };
  return {
    to: block !== null && heading_id !== null ? `${to}#${heading_id}` : to,
    state: { passage },
  };
}
