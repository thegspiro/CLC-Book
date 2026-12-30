/** The last search of each person, for as long as the page is open, to come back to. */

import type { Match, PieceFound, Query } from "./types";

export interface Search extends Query {
  /** Whether the words are to be replaced, and with what. */
  replaces: boolean;
  new: string;
  /** The places that are to stay as they are. */
  left: ReadonlySet<string>;
  /** The place that was looked at last. */
  opened: string | null;
}

export const blank: Search = {
  ...{ words: "", match_case: false, whole_words: false },
  ...{ replaces: false, new: "", left: new Set(), opened: null },
};

/** With the state of the piece, so that a number never means another place after a change. */
export const placeKey = (piece: PieceFound, match: Match) =>
  `${piece.id}.${piece.state}.${match.number}`;

const searches = new Map<string, Search>();
export const searchOf = (user: string) => searches.get(user) ?? blank;
export const keepSearch = (user: string, search: Search) => {
  searches.set(user, search);
};
/** For the tests. */
export const forgetSearches = () => {
  searches.clear();
};
